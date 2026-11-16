# Architecture: hosts run stacks

## Model

- A **stack** is one directory: a `docker-compose.yml` plus the files it mounts.
- A **host** lists the stacks it runs in its inventory `host_vars`.
- Most services exist on only one host. ntfy is the exception, and it is two different stacks
  (`ntfy-vps`, `ntfy-home`), because the services differ between the hosts.

Adding a service to a host means adding a directory under `stacks/` and one line in that host's `host_vars`.

## Repo layout

```
stacks/
  ntfy-vps/              ntfy                              (was vps/)
  ntfy-home/             ntfy + backfill                   (was home/)
  caddy/                 TLS front, host network: ntfy + /_ingest
  monitoring/            prometheus, grafana, alertmanager, loki, blackbox
    docker-compose.yml
    prometheus.yml.j2    *.j2 = rendered with inventory data (targets, hosts, tokens)
    grafana/provisioning/...
  kuma/                  Uptime Kuma
router/                  HAProxy config for OPNsense (not deployed by Ansible)
clients/                 ntfy-send, monit hooks
init.sh                  generates secrets
ansible/
  ansible.cfg
  inventory/
    hosts.yml
    group_vars/all.yml   settings shared by every host
    host_vars/vps.yml    stacks: [ntfy-vps, monitoring, kuma, caddy]
    host_vars/home.yml   stacks: [ntfy-home]
  roles/
    host/                once per host: podman, unattended-upgrades, port sysctl, agent, firewall
    stack/               once per stack: user, files, quadlet units, start/restart
  deploy.yml             host role, then the stack role for each entry in `stacks`
  upgrade.yml            OS upgrade one host at a time, waits for every stack
docs/
```

Example `host_vars/vps.yml`:

```yaml
ansible_host: vps.example.com
stacks: [ntfy-vps, monitoring, kuma, caddy]   # caddy last: it proxies the others
fail2ban_enabled: true
```

Optional `stacks/<name>/stack.yml`:

```yaml
user: ntfy                          # owning user (default: the stack name)
host_ports: [80, 443, 443/udp]      # ports bound by network_mode: host services
scrape: [{job: ntfy, port: 9091}]   # local metrics endpoints the agent scrapes
```

## Isolation between stacks

Each stack gets **its own unprivileged user** (named after the stack), with:

- `/srv/<stack>` for config and data
- its own Podman storage and network
- its own systemd user manager, which starts the stack at boot through lingering

What this buys:

- Container names can repeat across stacks (two `caddy` services don't clash).
- One stack can be restarted, upgraded or removed without touching the others.
- A compromised container can only reach its own stack's files.

The cost: containers in different stacks can't share a Podman network. When one stack has to reach
another, the target publishes on `127.0.0.1:<port>` (or on the WireGuard address) and the caller
connects to the host. Keeping cross-stack traffic to a minimum is part of the design.

Implemented that way: Caddy is its own stack (`stacks/caddy`) in the **host network** (`network_mode: host`).
Rootless, it still binds 80/443 thanks to the port sysctl, sees real client IPs, and reaches every stack's
`127.0.0.1` ports directly (ntfy `2586`, Prometheus `9090`, Loki `3100`). Its admin API is off, because
in the host network every local user could reach it.

## Conflict checks

- **Before touching the host:** two stacks on the same host publishing the same host port → the run stops.
- **On the host:** each stack's ports may be held only by that stack's user. Anything else (an old compose
  stack, docker, nginx, another stack) stops the run and names the process. This exists already.
- **Port sysctl:** `net.ipv4.ip_unprivileged_port_start` is set once per host, to the lowest port
  below 1024 across all its stacks.

## What is not a stack

Things that need the real host go into the `host` role and run as native packages, not containers:

- **The metrics and log agent (Alloy).** A rootless container can't see host disks, network or other users'
  processes, and can't read the full journal.
- **prometheus-podman-exporter:** one per stack user, because rootless Podman is per user. Not packaged for
  Debian 13, so the stack role adds it as a container unit next to the compose services
  (`127.0.0.1:9882 + stack index`); compose files don't mention it.
- **fail2ban** (VPS), the firewall (nftables), and WireGuard / Tailscale if used.

## Secrets

`init.sh` generates `stacks/ntfy-*/secrets.env`, `clients.env` and `ansible/inventory/group_vars/all/secrets.yml`
(Grafana admin password, ingest token, Alertmanager's ntfy token, optional healthchecks URL), all gitignored.
They can't be rebuilt without re-provisioning every client. Encrypting them in the repo (`ansible-vault`, or
`sops` + `age`) would make Git their backup; deferred for now.

## Deploy behaviour (carried over from the current playbook)

- The compose file is the only definition of services; each one becomes a Quadlet `.container` unit.
- `Restart=always`. Health checks kill unhealthy containers, so systemd restarts them. `Notify=healthy`
  makes dependent services wait for a healthy start.
- Bind mounts: `./data/...` is runtime state, created empty and never overwritten. Every other path is
  copied from the repo.
- `*.env` files are copied with their outer quotes removed. Podman takes quotes literally; compose strips them.
- New: `*.j2` files are rendered with inventory variables and deployed without the `.j2` suffix.
- Unsupported compose keys stop the run. Keys get added to the template as stacks need them.
- `force_handlers`: restarts run even when a later task fails.
