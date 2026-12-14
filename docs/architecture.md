# Architecture: hosts run stacks

## Model

- A **stack** is one directory under `stacks/`: a `docker-compose.yml` plus the files it mounts.
- A **host** lists the stacks it runs in its inventory `host_vars`.
- Most services exist on only one host. ntfy is the exception, and it is two different stacks
  (`ntfy-vps`, `ntfy-home`), because the services differ between the hosts.

Adding a service to a host means adding a directory under `stacks/` and one line in that host's `host_vars`.
Repo layout: [README](../README.md#repository-layout).

Example `host_vars/vps.yml`:

```yaml
stacks: [ntfy-vps, monitoring, kuma, caddy]   # deployed in this order; caddy last: it proxies the others
fail2ban_enabled: true
```

Optional `stacks/<name>/stack.yml`:

```yaml
user: ntfy                          # owning user (default: the stack name)
host_ports: [80, 443, 443/udp]      # ports bound by network_mode: host services
scrape: [{job: ntfy, port: 9091}]   # local metrics endpoints the agent scrapes
```

## Isolation between stacks

Each stack gets **its own unprivileged user** (named after the stack unless `stack.yml` sets one), with:

- `/srv/<user>` for config and data, no login
- its own Podman storage and network
- its own systemd user manager, which starts the stack at boot through lingering

What this buys:

- Container names can repeat across stacks (two `caddy` services don't clash).
- One stack can be restarted, upgraded or removed without touching the others.
- A compromised container can only reach its own stack's files.

The cost: containers in different stacks can't share a Podman network. When one stack has to reach
another, the target publishes on `127.0.0.1:<port>` and the caller connects to the host. Cross-stack
traffic is kept to a minimum.

Caddy is its own stack (`stacks/caddy`) in the **host network** (`network_mode: host`): a rootless container
can't reliably reach another user's `127.0.0.1` ports, a host-network one can. Rootless, it still binds 80/443
thanks to the port sysctl, sees real client IPs, and reaches every stack's `127.0.0.1` ports directly
(ntfy `2586`, Prometheus `9090`, Loki `3100`). Its admin API is off, because in the host network every local
user could reach it.

### Containers reaching the host's own public name

Rootless Podman (pasta) gives the containers the host's own public address. A container that connects to
`https://<ntfy host>` on the same VPS therefore talks to itself (`ECONNREFUSED <public IPv4>:443`, plus
`ENETUNREACH` for IPv6). Every container on a host whose Caddy serves the name gets
`AddHost=<name>:host-gateway` (`local_names` in group_vars), so the name points at the host and Caddy answers.
`localhost` would not work: inside a container it is the container itself.

## What is not a stack

Things that need the real host go into the `host` role and run as native packages, not containers:

- **The metrics and log agent (Alloy).** A rootless container can't see host disks, network or other users'
  processes, and can't read the full journal.
- **fail2ban**, the firewall (nftables), UDP forwards (socat).

**prometheus-podman-exporter** is the exception: rootless Podman is per user, so it runs once per stack
user, and it isn't packaged for Debian 13. The stack role adds it as a container unit next to the compose
services (`127.0.0.1:9882 + stack index`); compose files don't mention it.

## What `deploy.yml` does

### Checks first, before touching a host

- the OS version
- every stack's compose keys are ones the playbook can translate (anything else stops the run; keys get
  added to the template as stacks need them)
- every mounted file exists
- no two stacks on a host share a user or a host port
- on the host: each stack's ports are free or already held by that stack's own user. An old `podman compose`
  or docker stack, nginx, or another stack holding them stops the run and names the process.

### Host role (once per host)

- Packages, unattended security upgrades.
- Sysctl: `net.ipv4.ip_unprivileged_port_start` from the lowest port any stack needs (VPS: 80), and ping
  sockets for all users (ICMP probes).
- **Firewall** (nftables): SSH plus every public port of the host's stacks. Ports bound to `127.0.0.1` are never
  opened. `firewall_port_sources` limits a port to given sources; `firewall_open_ports` adds extra ports
  (`[8443, 51820/udp]`).
- **UDP forwards** (`udp_forwards`): one socat unit per entry (`<name>-forward.service`), listen port opened in
  the firewall. Idle per-client socat children exit after `idle_timeout` (default 300 s), so a stale one can't
  keep a client cut off.
- **SSH**: key-only, no agent forwarding. It refuses to apply if the user Ansible connects as has no
  `authorized_keys`, so a run can't lock you out.
- **fail2ban** (`fail2ban_enabled`): sshd, and repeated bad tokens on the ingest endpoint.
- **Grafana Alloy** (agent): host metrics, container metrics, app metrics and the whole journal
  ([monitoring.md](monitoring.md#agent)).
- **textfile-metrics** timer: login sessions, fail2ban bans, pending reboots and upgrades as metrics.

### Stack role (once per stack)

- **Its own user** (see [Isolation](#isolation-between-stacks)).
- **Files**: everything in the stack directory is copied, except `docker-compose.yml`, `stack.yml` and `*.example`.
  - `*.j2` files are rendered with inventory data (targets, hosts, tokens) and deployed without the suffix.
  - `*.env` files lose their outer quotes: `podman --env-file` keeps quotes as part of the value, compose strips them.
  - `./data/...` mounts are runtime state, created empty and never overwritten. Every other path is copied from the repo.
- **Quadlet units**: the compose file is the only definition of services; each one becomes a systemd user unit with:
  - `Restart=always`: a crash or `podman kill` brings the container back after 10 s.
  - Health checks: an unhealthy container is killed and restarted. `Notify=healthy` makes dependents wait
    until it's healthy.
  - Lingering: everything starts at boot, without anyone logged in.
  - A service removed from the compose file is stopped, and its unit is deleted.
  - Plus a **podman-exporter** per stack user, added automatically.
- **Images with a fixed non-root user** (Prometheus, Alertmanager, Loki, Grafana) use `userns_mode: keep-id:uid=…`,
  so they can write the bind-mounted `./data` owned by the stack user.
- **Restarts**: a change marks the stack for restart on the host, so a run that fails half-way still restarts it
  on the next run (`force_handlers` as well).

Quadlet's `Exec=` doesn't expand container env vars, so command-line flags (e.g. Prometheus retention) live in
the compose file, not in env files.

## `upgrade.yml`

A full `apt` upgrade, rebooting only if Debian asks for it. It waits until every stack is active again, then
removes unused images. Hosts go one at a time in inventory order and it stops at the first failure, so both
ntfy servers are never down together.

## Secrets

Generated by `init.sh`, gitignored. Where everything lives and the options for backing it up:
[config-and-secrets.md](config-and-secrets.md).
