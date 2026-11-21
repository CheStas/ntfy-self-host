# Monitoring

Where data flows and why: [connectivity.md](connectivity.md). This page covers the components themselves.

## Components

Central side (on the VPS for option B; at home for option C):

| Component | Role | Notes |
|---|---|---|
| **Prometheus** | Metrics store, alert rules | Receives pushed metrics (`--web.enable-remote-write-receiver`). Retention 15 days / 3 GB (20 GB VPS disk) |
| **Grafana** | Dashboards | Data sources and dashboards provisioned from files in the repo |
| **Alertmanager** | Routes alerts | To ntfy (topic e.g. `alerts`); `Watchdog` heartbeat → healthchecks.io |
| **Loki** | Log store | Single-binary mode, filesystem storage, 14 days retention |
| **blackbox_exporter** | Probes | HTTP, TLS, DNS, ICMP; see [Certificates and DNS](#certificates-and-dns) |
| **Uptime Kuma** | Uptime checks, status page, notifies ntfy | Own stack. Checks are configured in its UI and stored in its database, not in Git, so its data gets backed up |

On every host (`host` role, native packages, not containers):

| Component | Role |
|---|---|
| **Agent** (Alloy, see below) | Collects host metrics + all journald logs, pushes to Prometheus/Loki |
| **prometheus-podman-exporter** | Per-container state, health, CPU and memory. One container per stack user (rootless Podman is per user; not packaged for Debian 13), on `127.0.0.1:<9882 + stack index>`, scraped by the local agent |
| **fail2ban** (VPS) | sshd jail via the systemd journal backend; Caddy jail for repeated 401s on the ingest endpoint. Caddy runs rootless, so it logs to a per-user journal: that jail reads all journals (`journalflags=1`; the default is system only). Bans in nftables. Logs to the journal (`logtarget = SYSTEMD-JOURNAL`), so Loki has the Ban/Found lines |
| **textfile-metrics** (timer, every minute) | Facts node_exporter can't see, as `*.prom` files in `textfile_dir` for Alloy's textfile collector: login sessions (`host_login_session_start_time_seconds`: user, remote host, tty), fail2ban jails and banned IPs (`fail2ban_*`), `host_reboot_required`, `host_apt_upgrades_pending` |

### Containers reaching the VPS's own public name

Rootless Podman (pasta) gives the containers the host's own public address. A container that connects to
`https://<ntfy host>` on the same VPS therefore talks to itself: `ECONNREFUSED <public IPv4>:443`, plus
`ENETUNREACH` for IPv6. Every container on a host whose Caddy serves the name gets
`AddHost=<name>:host-gateway` (`local_names` in group_vars), so the name points at the host and Caddy answers.
Alertmanager, Kuma and blackbox all keep using the normal public URL. `localhost` would not work: inside a container it is the container itself.

**Every host pushes, including the VPS.** On the VPS, the agent pushes to `127.0.0.1` instead of
the public URL. Prometheus scrapes only itself, and every host has the same agent setup.

## Agent: what runs on each host

### What it collects

**Metrics**, every 30–60 s:

- **Host:** CPU, load, memory, swap, disk space and I/O, filesystem errors, network traffic and errors,
  temperatures (Pi: `thermal_zone`), systemd unit states (failed units), uptime and reboots, clock sync.
- **Containers** (podman-exporter): running or stopped, restart count, CPU, memory, per container.
- **Apps with their own metrics:** ntfy (messages published, subscribers, HTTP errors), with
  `NTFY_METRICS_LISTEN_HTTP=127.0.0.1:<port>` so it isn't exposed on the LAN.
- **The agent itself:** queue length, failed sends, how much is buffered.

**Logs:** the whole systemd journal. That covers the OS, sshd, and **all containers**: Quadlet units log to
journald, labelled with unit and host.

### Choice of agent

| Agent | Metrics | Logs | Buffering during outages | Packaging |
|---|---|---|---|---|
| **Grafana Alloy** (recommended) | Built-in node exporter + scrapes local exporters, remote_write | journald → Loki | Metrics: on-disk WAL (default 8 h, configurable). Logs: retries with backoff, so a long outage may drop shipping; the logs are still in the local journal | Grafana's apt repo (arm64 + amd64), so a third-party repo |
| **Vector** | host_metrics + scrapes, remote_write | journald → Loki | Disk buffers for any sink, metrics and logs alike, the most robust | Vector's apt repo, third-party |
| **Prometheus agent mode + node_exporter + a log shipper** | Prometheus `--agent` scrapes node_exporter, remote_write | needs a separate shipper (Promtail is deprecated; fluent-bit) | Metrics: WAL | Prometheus and node_exporter are in **Debian main**, so they get security updates through unattended-upgrades |

Alloy: one binary, one config, built by the same people as Loki and Grafana. Vector, if log buffering
during long outages turns out to matter. The Debian-only route means more pieces.

### Example: Alloy config on the Pi (option B1)

`/etc/alloy/config.alloy`, rendered by Ansible (the token comes from the vault, the ports from the stacks on the host):

```alloy
// --- metrics ---------------------------------------------------------------
prometheus.exporter.unix "host" {
  enable_collectors = ["systemd"]          // on top of the defaults (cpu, meminfo, filesystem, ...)
}

prometheus.scrape "host" {
  targets         = prometheus.exporter.unix.host.targets
  scrape_interval = "30s"
  forward_to      = [prometheus.remote_write.central.receiver]
}

prometheus.scrape "local" {
  targets = [
    {__address__ = "127.0.0.1:9091", job = "ntfy"},
    {__address__ = "127.0.0.1:9882", job = "podman", stack = "ntfy"},
  ]
  scrape_interval = "30s"
  forward_to      = [prometheus.remote_write.central.receiver]
}

prometheus.remote_write "central" {
  external_labels = {host = "home"}
  endpoint {
    url               = "https://ingest.example.com/api/v1/write"
    bearer_token_file = "/etc/alloy/ingest-token"
  }
  wal {
    max_keepalive_time = "24h"             // keep unsent data up to a day (link outage)
  }
}

// --- logs ------------------------------------------------------------------
loki.relabel "journal" {
  forward_to = []
  rule {
    source_labels = ["__journal__systemd_unit"]
    target_label  = "unit"
  }
  rule {
    source_labels = ["__journal__systemd_user_unit"]   // rootless containers: ntfy.service, caddy.service ...
    target_label  = "unit"
  }
}

loki.source.journal "all" {
  max_age       = "12h"
  labels        = {host = "home"}
  relabel_rules = loki.relabel.journal.rules
  forward_to    = [loki.write.central.receiver]
}

loki.write "central" {
  endpoint {
    url               = "https://ingest.example.com/loki/api/v1/push"
    bearer_token_file = "/etc/alloy/ingest-token"
  }
}
```

The exact option names get checked against the Alloy version installed at implementation time.
Reading the journal requires the `alloy` user to be in the `systemd-journal` group; the host role sets that.

Matching VPS side (Caddy, B1):

```caddy
ingest.example.com {
	@token header Authorization "Bearer {env.INGEST_TOKEN}"
	handle @token {
		handle /api/v1/write      { reverse_proxy 127.0.0.1:9090 }
		handle /loki/api/v1/push  { reverse_proxy 127.0.0.1:3100 }
	}
	respond 403
}
```

### Disk writes on the Pi

The earlier note "don't run Prometheus or Loki on the Pi" was about **where the data is stored**:

- **Options that store data on the Pi** (a central Prometheus/Loki on the Pi, or option C placed on the Pi):
  constant writes for weeks of data, plus compaction, wear out SD cards. **Avoid**: put option C on TrueNAS or a
  home server instead.
- **Option B (agent only):** the agent's metrics buffer (WAL) does write continuously, but it's small: only
  unsent data plus a few hours of history, a fraction of a full store. Still, on an SD card:
  - Prefer booting the Pi from a USB SSD, or use a high-endurance SD card.
  - Scrape every 60 s instead of 15 s, which halves the writes.
  - Journald writes logs to the card anyway, with or without monitoring; cap it with `SystemMaxUse=`.
  - Check after deploy: the agent reports its WAL size, and `/proc/diskstats` shows the write rate.
- ntfy's message cache on the Pi also writes, but rarely.

## Certificates and DNS

All of these are probes with alert rules (blackbox_exporter unless noted).

**Certificates**

- **Expiry:** `probe_ssl_earliest_cert_expiry - time() < 10 days`.
  - Caddy renews when about 1/3 of the lifetime is left: day 60 of Let's Encrypt's 90-day certificates,
    and correspondingly earlier for the shorter certificates Let's Encrypt is phasing in.
  - Below 10 days therefore always means renewal has been failing for a while, and the alert doesn't
    fire during normal renewal.
- **Validity:** the probe fails (`probe_success == 0`) on a wrong hostname, a broken chain or an expired
  certificate. Alert after a few failed probes.
- **Probe from outside as well.** The VPS checking its own domain doesn't test the real external path. The agent
  at home can run the same probe (Alloy has a built-in blackbox exporter), and so can Kuma. HAProxy on OPNsense
  already verifies the VPS certificate: an expired certificate makes it fail over to home, quietly.

**DNS**

- **Records are correct:** `dns` probes for `A`/`AAAA` of every public name, asked of several public resolvers
  (1.1.1.1, 9.9.9.9, 8.8.8.8) **and** the domain's authoritative name server. The answer must equal the VPS IP.
  This catches typos, a changed VPS IP, hijacks, and a missing or wrong `AAAA` (a common silent IPv6 breakage).
- **CAA record** (optional): if set, a check that it still allows `letsencrypt.org`.
- **Domain registration expiry:** not something blackbox can do. Use `domain_exporter` (RDAP/WHOIS) and alert at
  < 30 days. An expired domain takes down everything at once.
- **Name server reachability:** a probe of each authoritative server, so a dead secondary is noticed before the primary fails too.

**Reachability of the rest**

- ICMP to the home WAN IP (from the VPS), and ICMP/HTTP to the VPS from home: each side sees the other.
- ntfy health on both servers, and the router's HAProxy health from the LAN.

## Backups (scope)

Most data in this repo is **disposable or declarative**:

| Data | Rebuildable? | Backup |
|---|---|---|
| Configs, dashboards, alert rules | Yes, from Git | Git |
| Prometheus / Loki history | No, but rarely matters | Skip |
| Caddy certificates | Re-issued automatically | Skip |
| ntfy users and tokens | Yes, from `secrets.env` (declared via env, not created by hand) | via secrets |
| ntfy message cache | Short-lived by design | Skip |
| **`secrets.env`, `clients.env`** | **No.** Lose them and every client (HA, OPNsense, phones) needs new tokens | **Yes** |
| **Uptime Kuma database** | No: checks are configured in its UI | **Yes** (or define checks in code later) |

So the real backup need here is **the secrets**. Plan: encrypt them in the repo (`ansible-vault`, or `sops` + `age`),
so the Git remote is their backup and Ansible decrypts them at deploy time. Kuma's database gets a small
nightly copy, at least until its checks live in code.

Backups of the NAS, media and photos are **out of scope here**: they belong to those services (TrueNAS
replication or cloud sync tasks), and will come into this repo if and when those services do. What **is** in
scope is **monitoring** those backups: TrueNAS alerts and backup task results → ntfy, plus a "last successful
backup" age alert once their metrics are collected.

## VPS sizing

Estimates for the VPS running ntfy-vps, monitoring (option B), Uptime Kuma, plus the agent, podman-exporter and
fail2ban, collecting ~2 hosts. To be checked against real numbers after deploy.

| Component | RAM (typical) |
|---|---|
| Debian base, sshd, journald | 200–300 MB |
| ntfy + Caddy | 60–100 MB |
| Prometheus (~10–20k series) | 200–400 MB |
| Loki (single binary) | 150–300 MB |
| Grafana | 100–200 MB |
| Alertmanager + blackbox + domain_exporter | 60–100 MB |
| Uptime Kuma | 100–200 MB |
| Alloy | 100–200 MB |
| podman-exporter × stacks, fail2ban | 100–150 MB |
| **Total** | **~1.1–2 GB** |

| | Minimum | Recommended |
|---|---|---|
| vCPU | 1 | 2 (Grafana queries, Loki compaction) |
| RAM | 2 GB + 2 GB swap | 4 GB |
| Disk | 30 GB | 40–60 GB SSD |

Disk breakdown:

- Images: ~3 GB.
- Prometheus: ~2–4 GB for 30 days at 30 s scrapes.
- Loki: ~1–2 GB for 30 days of light logs.
- OS: ~3 GB.
- Headroom: the rest.

Network: the push from home is a few GB per month at most, negligible for any VPS plan.

The Pi: the agent adds ~100–200 MB RAM. Fine on a 2 GB+ Pi 4/5.

## Later

- **Image update notifications** (Diun or similar): deferred.
