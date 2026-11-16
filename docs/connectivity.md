# Connectivity and trust

Two separate questions:

1. How do home metrics and logs get to the central monitoring? (machine to machine)
2. How do you reach the admin UIs (Grafana, Prometheus, Kuma)? (you to the VPS)

## Trust order

**Home is more trusted than the VPS.** The VPS has a public IP and public services, so it's the machine
most likely to be compromised. Home holds the valuable things: NAS, photos, media.

Rule that follows: **nothing on the VPS should be able to open a connection into home** (the network or
any home device). Connections from home to the VPS are fine.

## 1. Home metrics and logs → central monitoring

### Option A: WireGuard tunnel, VPS pulls from home

Prometheus on the VPS scrapes the Pi over a WireGuard tunnel ending on OPNsense.

- **Pros:** the standard pull model, so `up == 0` shows "home unreachable" immediately. No public ingest endpoint.
- **Cons:** breaks the rule above. By design, the VPS opens connections into home. If the VPS is
  compromised, the attacker holds a working tunnel key, and only OPNsense rules (VPS → Pi agent port, nothing
  else) stand between them and the LAN. No data is collected during a link outage, which leaves a gap.

**Not recommended.**

### Option B: home pushes to the VPS

An agent on each home host collects metrics and logs and **sends** them out to the VPS. Details of the
agent, its config, and what it sends are in [monitoring.md → Agent](monitoring.md#agent-what-runs-on-each-host).

How the push gets to the VPS (transport):

| Transport | How | Pros | Cons |
|---|---|---|---|
| **B1: public HTTPS + token** | Caddy on the VPS exposes `ingest.<domain>`, routes `/api/v1/write` → Prometheus and `/loki/api/v1/push` → Loki, requires a bearer token | Nothing to set up at home; works from any network | A public endpoint to keep patched. A leaked token lets someone write junk (not read). Fail2ban can ban repeated 401s |
| **B2: WireGuard, one-way by firewall** | Tunnel between OPNsense and the VPS. OPNsense rules on the WireGuard interface: home → VPS ingest port allowed, **nothing allowed from the VPS side** (only replies to home's own connections pass) | No public ingest endpoint | WireGuard + rules on OPNsense; the one-way property depends on those rules staying correct |
| **B3: Tailscale / NetBird with ACLs** | Pi and VPS join an overlay network; ACL allows `home → vps:ingest` only | No public endpoint, no OPNsense changes; ACLs are enforced on the receiving device, so the VPS can't reach the Pi even if compromised | A third-party control plane (or a self-hosted one that has to live somewhere other than the VPS); see [Tailscale](#tailscale--netbird--headscale) |

**If the VPS is compromised (all B variants):** the attacker can read home metrics and logs (hostnames,
service names, any secrets that leak into logs) and feed fake data. They can't open a connection into home.

During a link outage, the agent buffers metrics and sends them when the link returns.

### Option C: central monitoring at home, home pulls from the VPS

Prometheus, Loki and Grafana run **at home**: on TrueNAS (as an app) or on a home server with real disks,
not on the Pi. The VPS is just one more monitored target. Home connects **out** to the VPS:

- The VPS exposes its exporters (host, podman, ntfy) through Caddy with a token, or over B2/B3. Home Prometheus scrapes them.
- VPS logs: keep a small Loki on the VPS, and add it to home Grafana as a second data source (home queries it outward).
  Or the VPS pushes logs to a home endpoint, but that's a VPS → home connection again, which breaks the rule.

- **Pros:**
  - The VPS never holds home data.
  - Home has the disks and is the trusted side.
  - The VPS is watched from outside, which is a real external view of it.
  - Fits the future infra repo: NAS, media and photo services are at home, so most monitoring targets are local.
- **Cons:**
  - **During a home link outage, alerts can't reach you away from home.** Alertmanager at home can only
    reach home ntfy, which is on the LAN. This needs an external dead man's switch (healthchecks.io) that pings
    from home and alerts when the pings stop.
  - Needs an always-on home box with enough RAM and disk (not the Pi).
  - The VPS's own logs are split (Loki on the VPS, queried from home), or limited.

### Recommendation

- **Now: B1.** Nothing to set up at home, and no path into home. The public endpoint is token-protected and covered by fail2ban.
- **Later, when NAS/media/photo services join the infra repo: reconsider C.** Most targets will be at home
  then, and keeping their data at home is natural. The VPS would become a monitored target plus an external
  prober (blackbox / Kuma checking home's public face).
- B2/B3 swap in for B1 at any time if a public ingest endpoint becomes unwanted. Only the URL in the agent changes.

## 2. Admin access (you → VPS UIs)

The admin UIs listen only on `127.0.0.1` (or a tunnel address) on the VPS, never publicly.

### SSH tunnel

```sh
ssh -N -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 vps    # then http://localhost:3000
```

- **One-way.** `-L` forwards connections from your device to the VPS only. The VPS can't open anything
  back. Don't use SSH agent forwarding (`-A`) to the VPS: a compromised VPS could use your agent while you're connected.
- Nothing to install or run. On Android: Termux (`pkg install openssh`) or an SSH app that supports port forwarding.
- Cons: clumsy on a phone, and it only works while the tunnel runs.

### WireGuard from your devices to the VPS

**WireGuard is not one-way.** Once a peer is up, either side can send packets to the other. A compromised
VPS can open connections to your laptop's tunnel address. Correction to the earlier version of these docs:

- It reaches **the device itself**: anything listening on the laptop or phone, on any interface.
- It doesn't reach the **home network** through the device, as long as the device doesn't route or forward
  (the default on laptops and phones). Set the device's `AllowedIPs` to the VPS's tunnel address only (`/32`),
  so the device sends nothing else into the tunnel.
- On a laptop, add a firewall rule on the WireGuard interface: drop new incoming connections, allow replies.
  That makes it effectively one-way. Phones can't do that easily, but they listen on very little.

Cons: a tunnel key on the VPS, plus keys per device and config to maintain.

### Tailscale / NetBird / Headscale

Tailscale is WireGuard plus a coordination service that handles keys, NAT traversal and **ACLs**.

- **Directional access:** an ACL like "my devices → `tag:vps` ports 3000, 9090; `tag:vps` → nothing" is
  enforced by the **receiving** device's Tailscale client. A compromised VPS can't reach your laptop or the Pi,
  even with the VPS's keys. Plain WireGuard can't do that without firewall rules on every device.
- Works behind NAT with nothing to open. Phone apps exist, and MagicDNS names make it easy to use.
- **Cons:**
  - A third-party account and control plane (free personal plan). Whoever controls the account, or the
    service, can change ACLs and add devices. Tailnet Lock protects against new devices being added
    without your signature, but the ACLs themselves still come from the control plane.
  - A daemon running on each device.
- **Self-hosted control planes** (Headscale for Tailscale clients, or NetBird) remove the third party. But
  the control server has to run somewhere. On the VPS it defeats the purpose: a compromised VPS would control
  the ACLs. At home, it needs to be reachable from outside.
- The same network can also carry option **B3** (home → VPS push).

### Others

- **Cloudflare Tunnel + Access:** no open ports, single sign-on in front of Grafana. Cloudflare terminates TLS
  and sees the traffic, and it's another external dependency. Fine for convenience, not the most private option.

### Recommendation

- **Now:** SSH tunnel. Zero setup, one-way.
- **If phone access becomes routine:** Tailscale with "devices → VPS only" ACLs, if a third-party
  account is acceptable. Otherwise WireGuard with `/32` AllowedIPs and an incoming-drop rule on the laptop.
