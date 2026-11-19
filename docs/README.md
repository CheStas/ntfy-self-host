# Infrastructure plan

This repo started as ntfy-ha. The plan is to turn it into a general infrastructure repo, with ntfy as
one stack among several.

| Doc | Contents |
|---|---|
| [architecture.md](architecture.md) | Hosts and stacks model, repo layout, isolation, how deploy works |
| [connectivity.md](connectivity.md) | Trust order, how home data reaches monitoring (options A/B/C), admin access (SSH, WireGuard, Tailscale) |
| [monitoring.md](monitoring.md) | Components, the agent on each host (with config), certificates and DNS checks, backup scope, VPS sizing |
| [plan.md](plan.md) | Implementation steps, in order |
| [config-and-secrets.md](config-and-secrets.md) | Where config and secrets live; Vault, SOPS, git-crypt, secret managers; a recommendation |

## Decisions

| Topic | Decision | Status |
|---|---|---|
| Repo | Move everything into a new **infra** repo; ntfy becomes one stack in it and this repo is retired | decided |
| Deploy model | Hosts list the stacks they run; one unprivileged user per stack; rootless Podman + Quadlet | decided |
| Trust | Home is more trusted than the VPS: nothing on the VPS may open connections into home | decided |
| Monitoring | Prometheus, Grafana, Alertmanager (→ ntfy), Loki, blackbox, Uptime Kuma | decided |
| Per host | Agent (Alloy), prometheus-podman-exporter (container per stack user), fail2ban (VPS) | implemented |
| Home data → monitoring | **B1**: push over HTTPS + token (`NTFY_BASE_URL/_ingest`); revisit **C** when NAS/media services join | implemented |
| Admin access | SSH tunnel; Tailscale with one-way ACLs or WireGuard as later options | implemented (SSH tunnel) |
| Backups | None for now. Later: encrypt secrets in the repo (options: [config-and-secrets.md](config-and-secrets.md)), copy the Kuma database | deferred |
| VPS size | Current VPS, 20 GB disk. Retention sized for it (Prometheus 15 d / 3 GB, Loki 14 d); tune once metrics show real usage | decided |
| Image update notifications (Diun) | Later | deferred |
| Public proxy | Caddy is its own stack (`stacks/caddy`, host network): serves ntfy and the ingest endpoint, reaches other stacks on `127.0.0.1` | implemented |
| Agent | Grafana Alloy | implemented |
| Pi storage | Boots from SSD, so the agent's buffer and journald writes are not an SD-wear concern | decided |
