# Connectivity and trust

## Trust order

**Home is more trusted than the VPS.** The VPS has a public IP and public services, so it's the machine
most likely to be compromised. Home holds the valuable things: NAS, photos, media.

Rule that follows: **nothing on the VPS can open a connection into home** (the network or any home device).
Connections from home to the VPS are fine.

## Home metrics and logs → the VPS

Home **pushes**. The agent on each home host sends metrics and logs over public HTTPS to
`NTFY_BASE_URL/_ingest`, with a bearer token. Caddy on the VPS checks the token and routes to Prometheus/Loki
([monitoring.md](monitoring.md#agent)). It's a path on the ntfy name, so there's no extra DNS record or
certificate.

- Nothing to set up at home; works from any network; no path into home.
- A leaked token lets someone write junk, not read. fail2ban bans repeated 401s.
- During a link outage the agent buffers metrics (24 h) and sends them when the link returns. The
  `HostMissing` alert fires in the meantime.
- If the VPS is compromised, the attacker can read home metrics and logs (hostnames, service names, anything
  that leaks into logs) and feed fake data. They can't open a connection into home.

## Admin access (you → VPS UIs)

The admin UIs (Grafana, Prometheus, Alertmanager, Kuma) listen only on `127.0.0.1` on the VPS. Reach them
with an SSH tunnel ([command in the README](../README.md#monitoring)).

- **One-way.** `-L` forwards connections from your device to the VPS only; the VPS can't open anything back.
- Don't use SSH agent forwarding (`-A`) to the VPS: a compromised VPS could use your agent while you're connected.
- On Android: Termux (`pkg install openssh`) or an SSH app that supports port forwarding.

## If this changes

- **No public ingest endpoint wanted:** WireGuard between OPNsense and the VPS with firewall rules that allow
  only home → VPS, or Tailscale/NetBird with an ACL `home → vps:ingest`. Only the URL in the agent changes.
- **Phone access becomes routine:** Tailscale with "my devices → VPS only" ACLs (enforced on the receiving
  device, so a compromised VPS can't reach back). Plain WireGuard is **not one-way**: use `/32` `AllowedIPs`
  and a drop-incoming rule on the laptop's WireGuard interface.
- **Most targets end up at home** (NAS, media, photo services): move central monitoring to home (TrueNAS or a
  home server, not the Pi), pulling from the VPS. Needs an external dead man's switch, since home alerts can't
  reach you away from home during a link outage.
