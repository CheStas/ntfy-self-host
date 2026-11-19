# 10. Monitoring (optional)

**Goal:** deploy a **real** stack from the repo's `stacks/` folder, the monitoring stack, plus
the agent that feeds it. Both run next to the hand-made Caddy and ntfy without touching them.
**New ideas:** a stack that isn't in the step folder (`stacks_root`), `deb822_repository` (a
third-party apt repo), templates that branch on `inventory_hostname`, `hostvars`, `force_handlers`.

Folder: `guide/steps/10-monitoring/`. It's optional: monitoring is big, and steps 1–9 already
cover every Ansible idea in the real config. Do it if you want monitoring before the switch-over.

## What runs

```
VPS
 ├─ alloy (apt package, systemd)   host metrics, journal (all logs), podman-exporter, ntfy metrics
 │      └─ pushes to ─┐
 └─ user "monitoring" (rootless)   ▼
      prometheus  127.0.0.1:9090   metrics, alert rules
      alertmanager 127.0.0.1:9093  → ntfy topic "alerts"
      loki        127.0.0.1:3100   logs
      grafana     127.0.0.1:3000   dashboards (SSH tunnel)
      blackbox, domain             probes: ntfy health, DNS, certificate and domain expiry
      podman-exporter 127.0.0.1:9882  container metrics of this user (added by the role)
```

Everything listens on `127.0.0.1`. No public port, no firewall change, no Caddy change.

## Files

The stack is **not copied**: `stacks_root` points at the repo's real `stacks/` folder. That
means `stacks/monitoring/` and the `NTFY_BASE_URL` in `stacks/ntfy-vps/config.env` are the same
files the real config uses.

<<< @/../steps/10-monitoring/inventory/group_vars/all/main.yml

<<< @/../steps/10-monitoring/site.yml

The agent role is the real `alloy.yml`:

<<< @/../steps/10-monitoring/roles/agent/tasks/main.yml

Its template decides per host where to send data. On `monitoring_host` it sends straight to
`127.0.0.1`; on other hosts it goes over HTTPS to Caddy's `/_ingest` with a token. That's the
`{% set local = inventory_hostname == monitoring_host %}` at the top of
[`config.alloy.j2`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/host/templates/config.alloy.j2).
`public_ipv4` reads another host's facts through `hostvars[monitoring_host]`: any host's
variables are reachable that way.

`force_handlers = True` in `ansible.cfg`: if a later task fails, handlers that were already
queued (restart alloy) still run. So a failed run never leaves a changed config file with the old
process still running.

## Check first

```sh
ssh vps sudo ss -Htlnp '( sport = :9090 or sport = :9093 or sport = :3000 or sport = :3100 or sport = :9882 or sport = :12345 )'   # empty
grep NTFY_BASE_URL ../../../stacks/ntfy-vps/config.env     # your real domain? (probes and alerts use it)
ssh vps df -h /                                             # Prometheus keeps up to 3 GB, Loki 14 days
```

Secrets:

```sh
cd guide/steps/10-monitoring
cp inventory/group_vars/all/secrets.yml.example inventory/group_vars/all/secrets.yml
# set grafana_admin_password; alertmanager_ntfy_token = a token allowed to publish to "alerts"
# on your current (hand-made) ntfy, or leave it: alerts then fail to send until step 11.
```

## Run

```sh
ansible-playbook site.yml --check     # first time: Alloy and the new user "monitoring" are skipped, with a note
ansible-playbook site.yml
ssh -N -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 -L 9093:127.0.0.1:9093 vps
```

Open `http://localhost:3000` (admin / `grafana_admin_password`): dashboard *Infra overview*.
Prometheus at `:9090` → *Status → Targets*. Everything should be *up* after a minute.

## Try it

1. Change `scrape_interval` in `group_vars/all/main.yml` to `30s` and run. Both the Alloy config
   (handler: restart alloy) and `prometheus.yml` (stack restart) change. **One variable, two
   places**: that's why the settings live in the inventory and not in each file.
2. Look at the rendered result: `ssh vps sudo cat /etc/alloy/config.alloy` and
   `ssh vps sudo cat /srv/monitoring/prometheus/prometheus.yml`.
3. Make an alert fire. Add a URL that can't work to `probes_http`, e.g.
   `- "https://does-not-exist.invalid/"`, and run. After 5 minutes Prometheus *Alerts* shows
   **ProbeFailed** firing, and Alertmanager (`:9093`) tries to send it to ntfy. Remove the URL and run again.

## Verify

```sh
ssh vps systemctl is-active alloy
ssh vps 'sudo -u monitoring XDG_RUNTIME_DIR=/run/user/$(id -u monitoring) podman ps'
```

## Clean up

<<< @/../steps/10-monitoring/cleanup.yml

```sh
ansible-playbook cleanup.yml       # deletes all collected metrics and logs too
```

## In the real config

- `alloy.yml` is part of the host role (every host gets the agent). The home host's agent pushes
  through Caddy's `/_ingest` endpoint with `ingest_token`.
- `kuma` (Uptime Kuma) is a second monitoring stack on the VPS.
- [`docs/monitoring.md`](https://github.com/CheStas/ntfy-self-host/blob/main/docs/monitoring.md)
  explains every alert and probe.
