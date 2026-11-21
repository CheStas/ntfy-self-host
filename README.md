# ntfy: VPS primary, home backup, failover on the router

```
 HA / OPNsense / Linux ──► router :8080 (HAProxy) ──► VPS ntfy ──► phone, anywhere
                                   │ VPS unreachable
                                   └──► home ntfy ──► phone on home Wi-Fi
                                            └── backfill ──► VPS (when it's back, silent "[delayed]" copies)
```

Reliability order assumed: VPS > internet link > home server. So the home server is never in the
normal path: if it dies, nothing changes. It only matters when the link (or VPS) is down.
The switch lives on OPNsense because the router going down already means the link is down —
it adds no new failure mode.

| Situation | Result |
|---|---|
| All up | Router → VPS. Home server unused. |
| Home server down | Nothing changes. |
| Link / VPS down, you're home | Router health check marks the VPS down (~5–10 s), sends to the home server; phone gets it on Wi-Fi. Backfill posts "VPS unreachable" on `relay`. When the link returns, everything is copied to the VPS as silent `[delayed HH:MM]` messages, plus a "reachable again" notice. |
| Link down, you're away | Delivered late via backfill; nothing lost. |
| First seconds of an outage | The first request to the dead VPS fails to connect (≤3 s), HAProxy marks it down and retries that same request on the home server. Nothing lost. |
| Router down, or both servers down | Messages are lost (senders get an error). The router being down means the link is down anyway; both servers down at once is rare enough to accept. |

## Repository layout

Hosts run **stacks**: one directory per stack under `stacks/`, deployed by Ansible as rootless Podman
containers. Which host runs which stack is in `ansible/inventory/host_vars/`. Background, the trust model
and the reasoning behind the choices: [docs/](docs/README.md).

```
stacks/ntfy-vps/   ntfy (VPS)                 config.env (commit), secrets.env (generated)
stacks/ntfy-home/  ntfy + backfill (home)     config.env (commit), secrets.env (generated), backfill/
stacks/caddy/      TLS front on the VPS       Caddyfile.j2 (ntfy + metrics/log ingest)
stacks/monitoring/ Prometheus, Alertmanager, Loki, Grafana, blackbox, domain expiry
stacks/kuma/       Uptime Kuma
router/            HAProxy for OPNsense       config.env, haproxy.cfg, docker-compose.yml (Linux alternative)
clients/           ntfy-send, monit-ntfy[-urgent] (OPNsense Monit hooks)
ansible/           deploy.yml, upgrade.yml, remove.yml, inventory/, roles/host, roles/stack
tools/             make-dashboards.mjs (generates the Grafana dashboard JSON)
guide/             step-by-step Ansible guide: one runnable folder per step (cd guide && npm i && npm run dev)
init.sh            writes the secrets: stacks/ntfy-*/secrets.env, clients.env, ansible/inventory/group_vars/all/secrets.yml
```

`config.env` = all ntfy/HAProxy/backfill settings and ACLs. `secrets.env` / `secrets.yml` = password hashes and
tokens only, gitignored. `*.example` files show the shape of the secrets.

## Setup

1. Edit `stacks/ntfy-vps/config.env`, `stacks/ntfy-home/config.env` and `router/config.env` (domain, LAN IPs,
   router IP, topics, TZ). `NTFY_BASE_URL` in the VPS file is also the public name Caddy serves and the
   monitoring probes check. Commit.
2. `./init.sh`: prompts for your password, generates secrets. Each sender gets one token that
   works on **both** servers, so the router can send the same request to either.
3. Set both hosts in `ansible/inventory/hosts.yml` and the router IP in `ansible/inventory/host_vars/home.yml`.
   Then `cd ansible && ansible-playbook deploy.yml` ([Deploy with Ansible](#deploy-with-ansible)).
   The VPS needs a DNS record for `NTFY_BASE_URL` and ports 80/443 reachable; Caddy gets the certificate.
4. Router: configure HAProxy (below).
5. Phone: subscribe to `alerts` on the VPS server (monitoring alerts).

Adding a sender: append a `publisher:tk_…:name` entry (any `tk_` + 29 lowercase alphanumerics)
to `NTFY_AUTH_TOKENS` in both `secrets.env` files, then re-run `deploy.yml`.
Adding a topic: just use it. Add it to `BACKFILL_TOPICS` if outage messages on it should reach the VPS later.

## Deploy with Ansible

New to Ansible? [`guide/`](guide/docs/index.md) builds this config up in small steps, each one
runnable on its own against a real host and undone with its own `cleanup.yml`.

Needs `ansible-core` 2.18+ on your machine (no collections); the hosts need only SSH and Python (preinstalled on Debian).
Targets: **Debian 13+** (VPS) and **Raspberry Pi OS 13 "trixie", 64-bit** (home). Older releases ship
Podman 4.3, which has no Quadlet, and the playbook stops with a message.

```sh
cd ansible
ansible-playbook deploy.yml            # all hosts; -l vps or -l home for one
ansible-playbook upgrade.yml           # OS updates, one host at a time
ansible-playbook remove.yml -l vps -e stack=kuma   # remove a stack (take it out of host_vars first); data kept in /srv/removed/
```

Re-run `deploy.yml` after any change in a stack directory or the inventory. A stack only restarts when one of
its files changed.

### Test before deploying

```sh
cd ansible
ansible-playbook render.yml -l vps        # everything deploy.yml would write, into rendered/vps/; no connection
ansible-playbook deploy.yml -l vps --check --diff
```

`render.yml` also runs `quadlet -dryrun` on the generated units if Podman is installed locally.
More levels (running a container locally, `--check` against your own machine, a throwaway VM):
[guide/docs/testing.md](guide/docs/testing.md).

### What `deploy.yml` does

**Checks first, before touching a host:**

- the OS version
- every stack's compose keys are ones the playbook can translate (anything else stops the run)
- every mounted file exists
- no two stacks on a host share a user or a host port
- on the host: each stack's ports are free or already held by that stack's own user. An old `podman compose`
  or docker stack, nginx, or another stack holding them stops the run and names the process.

**Host role** (once per host):

- Packages, unattended security upgrades.
- Sysctl: unprivileged ports from the lowest port any stack needs (VPS: 80), and ping sockets for all users (ICMP probes).
- **Firewall** (nftables): SSH plus every public port of the host's stacks. Ports bound to `127.0.0.1` are never
  opened. `firewall_port_sources` limits a port to given sources (home: 8080 from the router only).
  `firewall_open_ports` adds extra ports (`[8443, 51820/udp]`).
- **UDP forwards** (`udp_forwards`, VPS: WireGuard for IPv4-only clients, `:55888` → OPNsense `:51820` over IPv6):
  one socat unit per entry (`<name>-forward.service`), listen port opened in the firewall. Idle per-client
  socat children exit after `idle_timeout` (default 300 s), so a stale one can't keep a client cut off.
- **SSH**: key-only, no agent forwarding. It refuses to apply if the user Ansible connects as has no
  `authorized_keys`, so a run can't lock you out.
- **fail2ban** (VPS): sshd, and repeated bad tokens on the ingest endpoint.
- **Grafana Alloy** (agent): host metrics, container metrics, ntfy metrics and the whole journal. On the VPS it
  sends to Prometheus/Loki directly; on other hosts it pushes over HTTPS to `NTFY_BASE_URL/_ingest`
  with a token, buffering metrics up to 24 h during an outage. On home it also probes the VPS's public URL,
  which tests the real external path.

**Stack role** (once per stack):

- **Its own unprivileged user** (default: the stack name; `stack.yml` can set it, e.g. both ntfy stacks
  use `ntfy`). Files in `/srv/<user>`; no login.
- **Files**: everything in the stack directory is copied, except `docker-compose.yml`, `stack.yml` and `*.example`.
  - `*.j2` files are rendered with inventory data (targets, hosts, tokens).
  - `*.env` files lose their outer quotes: `podman --env-file` keeps quotes as part of the value, compose strips them.
  - `./data/...` mounts are runtime state, created empty and never overwritten.
- **Quadlet units**: each compose service becomes a systemd user unit with:
  - `Restart=always`: a crash or `podman kill` brings the container back after 10 s.
  - Health checks: an unhealthy container is killed and restarted. Dependents wait until it's healthy.
  - Lingering: everything starts at boot, without anyone logged in.
  - A service removed from the compose file is stopped, and its unit is deleted.
  - Plus a **podman-exporter** per stack user (container metrics), added automatically.
- **Restarts**: a change marks the stack for restart on the host, so a run that fails half-way still restarts it
  on the next run.

`upgrade.yml` runs a full `apt` upgrade and reboots only if Debian asks for it. It waits until every stack is
active again, then removes unused images. Hosts go one at a time and it stops at the first failure, so both
ntfy servers are never down together. To update an image, change its tag in the compose file and run `deploy.yml`.

### Monitoring

Alerts go to the ntfy topic `alerts` on the VPS. They include:

- a host sending no data
- disk, memory, load and temperature
- failed systemd units, unhealthy or crash-looping containers
- failed probes: ntfy health, DNS answers, ICMP
- certificates expiring within 10 days, domain registration within 30

`docs/monitoring.md` explains each check. Set `healthchecks_url` in `secrets.yml` for an external dead
man's switch, which tells you when the whole VPS is down.

Retention is sized for a 20 GB disk: Prometheus 15 days / 3 GB (`stacks/monitoring/docker-compose.yml`),
Loki 14 days (`stacks/monitoring/loki/loki.yml`). Tune them once real usage is visible in Grafana.

Admin UIs listen on the VPS's `127.0.0.1` only. Reach them with an SSH tunnel:

```sh
ssh -N -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 -L 9093:127.0.0.1:9093 -L 3001:127.0.0.1:3001 vps
# Grafana http://localhost:3000 (admin / grafana_admin_password in secrets.yml)
# Prometheus :9090, Alertmanager :9093, Uptime Kuma :3001 (first visit creates its admin account)
```

The Grafana dashboard ("Infra overview") is generated: edit `tools/make-dashboards.mjs`, run
`node tools/make-dashboards.mjs`, deploy.

### Operating a host (as root)

```sh
u() { sudo -u "$1" XDG_RUNTIME_DIR=/run/user/$(id -u "$1") "${@:2}"; }   # run as a stack user
u ntfy systemctl --user status ntfy           # VPS stacks: ntfy, monitoring, kuma, caddy
u monitoring journalctl --user -u prometheus -f
u caddy systemctl --user restart caddy        # stop/start via systemctl; podman stop counts as a crash
u monitoring podman ps
u ntfy podman logs ntfy
```

## Router: HAProxy on OPNsense

Install `os-haproxy`, then under **Services → HAProxy → Settings** (labels may differ slightly between plugin versions).
The values are the ones in `router/config.env`; `router/haproxy.cfg` is the equivalent config to compare against.

- **Real Servers**
  - `vps`: FQDN `NTFY_VPS_HOST`, port 443, mode *active*, SSL on, verify SSL on, SNI = `NTFY_VPS_HOST`.
    For the CA, import *ISRG Root X1* under System → Trust → Authorities and select it.
  - `home`: address/port from `NTFY_HOME_ADDR`, mode **backup**, no SSL.
- **Health Monitor**: type HTTP, method GET, path `/v1/health`, HTTP host `NTFY_VPS_HOST`,
  interval `CHECK_INTERVAL`.
  In the `vps` server's advanced/pass-through options add `observe layer4 error-limit 1 on-error mark-down`
  (fast failover: the first failed connection marks the VPS down).
- **Backend Pool**: mode HTTP, servers `vps` + `home`, the health monitor above, and in the advanced
  pass-through options: `http-request set-header Host <NTFY_VPS_HOST>` (Caddy routes by Host),
  `option redispatch` and `retries 2` (retry a failed request on the home server).
- **Public Service**: listen on `<LAN IP>:8080` (add each VLAN IP that has senders), type HTTP, default backend = the pool.
- **Firewall**: allow sender networks → router TCP 8080. Optional: Unbound host override `ntfy.lan` → router IP.

Not on OPNsense? `cd router && docker compose up -d` on any Linux box runs `haproxy.cfg` with `config.env`.

## Senders

All senders use **one URL** (`http://<router>:8080`) and their own token from `clients.env`.

- **Home Assistant** — built-in ntfy integration: URL `http://<router>:8080`, topic `homeassistant`,
  token `NTFY_TOKEN_HOMEASSISTANT`. Or a `rest_command` posting to the same URL with
  `Authorization: Bearer <token>`.
- **Linux** — plain `curl -H "Authorization: Bearer <token>" -d "msg" http://<router>:8080/<topic>` works.
  Or install `clients/ntfy-send` to `/usr/local/bin` and `clients/ntfy-send.conf.example` → `/etc/ntfy-send.conf` (chmod 600):
  ```sh
  ntfy-send -t "Backup failed" -p high -g warning servers "restic exit 1"
  journalctl -u foo -n 20 | ntfy-send -t "foo crashed" servers -
  ```
- **OPNsense** — same script (POSIX sh), triggered by Monit. See the next section.

## OPNsense: Monit → ntfy

OPNsense's Monit can only *mail* alerts or *execute* a program. We use **Execute** with
`clients/monit-ntfy`, a tiny wrapper that turns Monit's `MONIT_SERVICE` / `MONIT_EVENT` /
`MONIT_DESCRIPTION` variables into an `ntfy-send` call.

Why not put an `ntfy-send …` command straight into Monit's *Path* field? Monit runs that field
**without a shell**: no quoting (a title with spaces gets split), no pipes, no `$MONIT_*` expansion,
and its `PATH` doesn't include `/usr/local/bin`, so `curl` isn't found. The wrapper takes care of that.

### 1. Install the scripts (one-time, over SSH)

The OPNsense web UI has no way to upload files or edit arbitrary files, so this step is CLI only.
Enable SSH under **System → Settings → Administration → Secure Shell** (enable, allow root login or
use an admin user with sudo; you can turn it off again afterwards). From this repo:

```sh
FW=root@192.168.1.1
scp clients/ntfy-send clients/monit-ntfy clients/monit-ntfy-urgent $FW:/usr/local/bin/
ssh $FW 'cd /usr/local/bin && chmod 755 ntfy-send monit-ntfy monit-ntfy-urgent'
# config: router LAN IP + the opnsense token from clients.env
ssh $FW 'umask 077; cat > /etc/ntfy-send.conf' <<EOF
NTFY_URL=http://192.168.1.1:8080
NTFY_TOKEN=$(sed -n 's/^NTFY_TOKEN_OPNSENSE=//p' clients.env)
EOF
```

`NTFY_URL` is the router's own LAN IP, because that's where HAProxy listens (`127.0.0.1` only works if
you add `127.0.0.1:8080` to the Public Service listen addresses). `curl` is part of the base install.

These files survive reboots and firmware updates, but they are **not** in the `config.xml` backup —
after a reinstall/restore, run the commands above again.

### 2. Configure Monit (web UI)

**Services → Monit → Settings**

- **General Settings**: *Enable Monit* on. *Polling Interval* (default 120 s) is how often tests run —
  and so the worst-case delay before a notification; lower it (e.g. 30 s) for quicker gateway alerts.
  Mail server settings aren't needed.

- **Service Tests Settings**: add tests whose **Action = Execute** and **Path = `/usr/local/bin/monit-ntfy`**.
  The defaults (`CPUUsage`, `SpaceUsage`, …) use action *Alert* (mail), so create ntfy copies:

  | Name | Condition | Action | Path |
  |---|---|---|---|
  | `ntfy_cpu` | `cpu usage is greater than 90% for 5 cycles` | Execute | `/usr/local/bin/monit-ntfy` |
  | `ntfy_mem` | `memory usage is greater than 85% for 3 cycles` | Execute | `/usr/local/bin/monit-ntfy` |
  | `ntfy_load` | `loadavg (5min) is greater than 4` | Execute | `/usr/local/bin/monit-ntfy` |
  | `ntfy_space` | `space usage is greater than 80%` | Execute | `/usr/local/bin/monit-ntfy` |
  | `ntfy_status` | `status != 0` | Execute | `/usr/local/bin/monit-ntfy` |
  | `ntfy_changed` | `changed status` | Execute | `/usr/local/bin/monit-ntfy-urgent` |

  The *Path* field accepts no spaces, so it can't take arguments. `monit-ntfy` sends to topic `opnsense`
  with priority `high`; `monit-ntfy-urgent` is the same with priority `urgent`. For another topic or
  priority, copy `monit-ntfy-urgent` and change the `exec` line.
  `for N cycles` means "only if it stays true for N polls" — use it to avoid noise from short spikes.
  If your version asks for a test *Type*, pick the one matching the condition (or *Custom*).

- **Service Settings**: attach the tests to services (edit a service → *Tests*):

  | Service (shipped by default) | Type | Watches | Tests |
  |---|---|---|---|
  | `$HOST` | System | the firewall itself | `ntfy_cpu`, `ntfy_mem`, `ntfy_load` |
  | `RootFs` | Filesystem, path `/` | disk full | `ntfy_space` |
  | `gateway_alert` | Custom (runs OPNsense's `gateway_alert.php`) | WAN gateway down / packet loss, down **and** recovered | `ntfy_changed` |
  | `carp_status_change` | Custom (only with CARP) | CARP failover | `ntfy_status` |

  Your own checks work the same way: any script that exits non-zero on a problem → service type
  *Custom*, its path, test `ntfy_status`.

  The default services may be disabled — enable the ones you use, and remove their mail-only tests if
  you don't use mail. Then **Apply**.

  `gateway_alert` fires when **any** monitored gateway is down or over its loss/delay limits — also a
  single WAN in a gateway group (gateways with *Disable Gateway Monitoring* are skipped). With one WAN
  of several down, the message still goes out via the VPS; only when all WANs are down does it go to
  the **home** server (phone on Wi-Fi), to be backfilled to the VPS later.

#### Recovered notifications

Monit runs the action once, when a test **starts** failing; the OPNsense UI doesn't expose Monit's
`else if succeeded` branch. Two ways to still get "recovered" messages:

- **`changed status` (recommended, used above)** — one test that fires whenever the script's exit
  code changes, i.e. on down *and* on recovery. Nothing is sent when Monit starts (the first run only
  sets the baseline). Both messages have the same title; the body shows the transition,
  e.g. `status changed (1 -> 0)`, plus the script's output on the way down.
- **A second, opposite test** — keep `ntfy_status` (`status != 0`) on the service and add
  `ntfy_ok` (`status = 0`, Execute) next to it. `status = 0` "fails" exactly when the check recovers.
  Drawbacks: it also fires after every Monit start (Apply, reboot) while all is fine, the service
  shows as failed in **Services → Monit → Status**, and Monit calls the event "Status failed", so point
  it at its own script with a fixed title, e.g. `/usr/local/bin/monit-ntfy-ok`:
  ```sh
  #!/bin/sh
  PATH=/usr/local/bin:/bin:/usr/bin; export PATH
  exec ntfy-send -t "${MONIT_SERVICE:-monit}: recovered" -p low -g white_check_mark opnsense \
    "${MONIT_DESCRIPTION:-recovered}"
  ```

Things to know:

- Monit executes the action **once per state change** (when the test starts failing), not every cycle.
  With `changed status`, a second WAN going down while the first is still down changes the output but
  not necessarily the exit code, so it may not send a second message.
- `MONIT_DESCRIPTION` contains Monit's text, and for Custom (program) services also the script's output,
  e.g. `status failed (1) -- WAN_DHCP: down`.
- If sending fails (router proxy down…), `ntfy-send` logs `ntfy-send failed [...]` to syslog.

### 3. Test it

1. **Script works** (SSH on the firewall):
   ```sh
   ntfy-send -t "test" opnsense "hello from opnsense"; echo "exit $?"   # expect exit 0 + phone notification
   ```
   `exit 1` + `curl: (7) Failed to connect` → wrong `NTFY_URL` / HAProxy not listening there.
   `curl: (22) … 401/403` → wrong token.

2. **Wrapper works with Monit's environment** (empty env, Monit's PATH):
   ```sh
   env -i PATH=/bin:/usr/bin:/sbin:/usr/sbin MONIT_SERVICE=test MONIT_EVENT="Status failed" \
     MONIT_DESCRIPTION="manual wrapper test" /usr/local/bin/monit-ntfy; echo "exit $?"
   ```

3. **End-to-end through Monit**: in **Service Settings** add a throw-away service
   `ntfy_selftest`, type *Custom*, path `/usr/bin/false`, test `ntfy_status`. Apply. Within one polling
   interval you get *"ntfy_selftest: Status failed"*. Watch it in **Services → Monit → Status**, or on the
   shell `monit status ntfy_selftest`. Delete the service afterwards.
   (Alternative: temporarily set `ntfy_space` to `space usage is greater than 1%`.)

4. **Failover path**: on the VPS `u ntfy systemctl --user stop ntfy` (or unplug the WAN), repeat step 1. The message
   arrives from the **home** server (**Services → HAProxy → Statistics** shows `vps` DOWN). Start the VPS
   again → within a minute a silent `[delayed HH:MM]` copy appears on the VPS plus a "reachable again" note on `relay`.

Nothing arrives? Check the Monit log (**Services → Monit → Log File**, or `System → Log Files → General`
filtered by `monit` / `ntfy-send`), and that the test's *Action* really is *Execute* (not *Alert*).

## Phone

Add both servers in the ntfy app and subscribe to the **same topics on both** (`homeassistant`, `opnsense`,
`servers`, `relay`). There are no duplicates: messages only reach the home server when the VPS was unreachable;
the later VPS copy is silent (`BACKFILL_PRIORITY=2`). Android: enable *instant delivery* for the home server.

## Notes

- **Rate limits**: ntfy limits requests per client IP. Behind the router all senders share one IP, so
  `config.env` raises the limits on both servers and exempts the router on the home server
  (`NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS`). Without this an alert storm gets HTTP 429.
- **iOS**: push for self-hosted servers goes via ntfy.sh/APNs and needs internet, so with the link
  down home messages only show when the app is open. Android is unaffected.
- **Placement**: run the home ntfy on a different box from Home Assistant if you can.
- **Attachments** uploaded during an outage stay on the home server; attachment URLs are backfilled.
- **LAN leg is plain HTTP** (tokens in clear on your LAN). Add a TLS frontend on HAProxy if that matters.
- **Versions**: image tags are pinned in the compose files; change them there.
- **Backfill** is a single dependency-free Node file (`stacks/ntfy-home/backfill/backfill.mjs`). `TZ` takes normal names (`Europe/Berlin`).

Tested with ntfy v2.14.0 + HAProxy 2.8 + Node 24: normal path, VPS outage → immediate failover of the
in-flight request → home → backfill (repeated outages).
