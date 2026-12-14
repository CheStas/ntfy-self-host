# Hosts

Inventory: `ansible/inventory/hosts.yml`, per-host settings in `host_vars/<host>.yml`, shared ones in
`group_vars/all/main.yml`. `upgrade.yml` goes one host at a time in inventory order.

## vps

Debian 13, public IP. Runs `ntfy-vps`, `monitoring`, `kuma`, `caddy` (in that order: caddy last, it proxies the
others and takes over 80/443).

- **Public ports**: 80, 443, 443/udp (Caddy, host network), SSH, plus the UDP forward below. Everything else
  binds to `127.0.0.1`.
- **fail2ban** (`fail2ban_enabled: true`): sshd, and repeated bad tokens on the ingest endpoint.
- **UDP forward** (`udp_forwards`): WireGuard for IPv4-only clients. `:55888` over IPv4 is forwarded by socat
  to OPNsense `:51820` over IPv6 (`wireguard-forward.service`). The listen port is opened in the firewall.
- **Agent** pushes to Prometheus/Loki on `127.0.0.1`.

### Sizing

Estimated RAM for everything above, collecting ~2 hosts:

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
| Disk | 20 GB (retention is sized for it) | 40–60 GB SSD |

Disk: images ~3 GB, OS ~3 GB, Prometheus up to 3 GB (retention cap), Loki ~1–2 GB. The push from home is a
few GB per month at most.

## home

Raspberry Pi OS 13 "trixie", 64-bit, booting from an SSD. Runs `ntfy-home` (ntfy + backfill).

- **Firewall**: extra ports `3493` and `8080` (`firewall_open_ports`). 8080 (ntfy) is limited to the router's
  LAN IP (`firewall_port_sources`): only HAProxy talks to home ntfy.
- **Agent** pushes over HTTPS to `NTFY_BASE_URL/_ingest`, and probes the VPS's public URL.
- The agent adds ~100–200 MB RAM; fine on a 2 GB+ Pi 4/5.
- **Disk writes**: the agent's WAL writes continuously but is small (unsent data plus a few hours). With an SSD
  that's no concern. On an SD card: use a high-endurance card, cap journald with `SystemMaxUse=`, and don't
  run Prometheus or Loki themselves on the Pi.

## Adding a host

An entry in `hosts.yml`, a `host_vars/<host>.yml` with its `stacks:` list (and firewall settings if it needs
more than SSH and its stacks' ports), then `ansible-playbook deploy.yml -l <host>`. Its agent pushes to the VPS
like home's does.
