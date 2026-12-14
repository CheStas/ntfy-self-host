# 11. The real config

**Goal:** read the real [`ansible/`](https://github.com/CheStas/ntfy-self-host/tree/main/ansible)
folder with everything from steps 1–10 in mind, then switch the VPS from the hand-made setup over to it.

There's no step folder: this step *is* the repo.

## Map: step → real file

| Step | Real file |
|---|---|
| 1 inventory | `ansible/ansible.cfg`, `ansible/inventory/hosts.yml` |
| 2 update | `ansible/upgrade.yml` |
| 3 variables | `ansible/inventory/group_vars/all/main.yml`, `host_vars/{vps,home}.yml` |
| 4 SSH | `ansible/roles/host/tasks/ssh.yml` |
| 5 firewall | `ansible/roles/host/tasks/firewall.yml`, `templates/nftables.conf.j2` |
| 6 roles | `ansible/roles/host/` (`tasks/main.yml`, `handlers/main.yml`), `fail2ban.yml` |
| 7, 8 containers | `ansible/roles/stack/tasks/main.yml`, `templates/container.j2` |
| 9 safety nets | `ansible/tasks/load_stacks.yml`, `ansible/filter_plugins/stacks.py`, `init.sh` |
| 10 monitoring | `ansible/roles/host/tasks/alloy.yml`, `stacks/monitoring/` |
| — the stacks | `stacks/ntfy-vps`, `stacks/caddy`, `stacks/kuma` (VPS), `stacks/ntfy-home` (home) |

## How `deploy.yml` runs

```
ansible-playbook deploy.yml [-l vps]
│
├─ pre_tasks                                       on every host, before any change
│   ├─ assert secrets.yml exists                   (step 9)
│   └─ load_stacks.yml                             read every stacks/<name>/docker-compose.yml + stack.yml
│       ├─ stack_problems: keys, files, users, ports   stop here if anything is wrong
│       └─ host_ports / public_ports               → firewall and sysctl use these
│
├─ role host                                       once per host
│   ├─ OS check (Debian 13+), packages, unattended-upgrades
│   ├─ sysctl: unprivileged ports from the lowest stack port (VPS: 80, for Caddy), ping sockets
│   ├─ firewall.yml    SSH + public_ports; firewall_port_sources limits sources
│   ├─ ssh.yml         key-only
│   ├─ fail2ban.yml    sshd + Caddy /_ingest jail (where caddy runs)
│   └─ alloy.yml       agent: direct to 127.0.0.1 on the VPS, via https://…/_ingest elsewhere
│
└─ tasks: include_role stack, loop: stacks        once per stack, in host_vars order
    ├─ ports free or own?                          (step 9)
    ├─ user, linger, files (*.j2 rendered, *.env unquoted, ./data created once)
    ├─ units: <user>.network, one .container per service, podman-exporter
    └─ restart if anything changed (marker), ensure running
```

### New compared with step 10

- **Two hosts.** `home` runs `ntfy-home` and its firewall allows port 8080 only from the router
  (`firewall_port_sources`). `deploy.yml -l vps` / `-l home` deploys one of them.
- **`stack.yml`** next to a compose file: `user:` (both ntfy stacks run as user `ntfy`),
  `host_ports:` (Caddy uses `network_mode: host` and binds 80/443 itself, so its ports aren't in
  `ports:`), `scrape:` (metrics endpoints the agent scrapes).
- **`*.env` files** are copied with outer quotes stripped (`dotenv_unquote`): Podman keeps quotes
  as part of the value, compose strips them.
- **Single source of truth:** `ntfy_base_url` is read from `stacks/ntfy-vps/config.env`, so the
  domain is set in one place for ntfy, Caddy, the probes and the alerts.
- **`init.sh`** generates every secret: ntfy users and tokens and the Ansible `secrets.yml`.
- **`upgrade.yml`**: `serial: 1`, reboots if needed, waits until every stack is active (healthy)
  before the next host.

[*What deploy.yml does*](https://github.com/CheStas/ntfy-self-host/blob/main/docs/architecture.md#what-deployyml-does)
is the reference list.

## Switching the VPS over

The VPS runs Caddy and ntfy set up by hand, plus some configs that aren't in this repo. The
switch-over replaces the hand-made setup with the repo's stacks.

### 1. Prepare (nothing changes yet)

- **Steps left applied**: the real config reuses the same names: table `host_fw`,
  `sshd_config.d/10-hardening.conf`, `fail2ban/jail.d/90-ansible.local`, user `monitoring`. It simply
  takes them over. Run `cleanup.yml` for steps **7, 8, 9** (the demo users aren't part of the real
  config). The motd from steps 3/6 stays unless you clean it up.
- **Everything public must be in a stack.** The real firewall opens *only* SSH and the ports of
  this host's stacks (Caddy: 80, 443, 443/udp). Compare with `state-before.txt`: any other public
  port gets dropped.
- **Every site the hand-made Caddy serves must be in `stacks/caddy/Caddyfile.j2`.** The repo's
  Caddyfile serves only the ntfy domain. Add the other sites first, or they go offline.
- **Rootful Docker:** the real `nftables.conf.j2` has a `forward` chain with `policy drop`. That's
  fine for rootless Podman, but it **cuts off published ports of Docker containers**. If anything
  must stay on Docker, move it into a stack first, or set `firewall_enabled: false` in
  `host_vars/vps.yml` until it's gone.
- **Config and secrets**: edit `stacks/ntfy-vps/config.env` (your domain, `NTFY_BASE_URL`), run
  `./init.sh`. ntfy users and tokens come from `secrets.env` (env variables), not from the old
  `user.db`, so **senders get new tokens** (`clients.env`). Note which senders use the old ones.
- **Inventory**: in `ansible/inventory/hosts.yml`, either set `ansible_host` for `vps`, or delete
  that line to use your `~/.ssh/config` alias. Set `ssh_port`/`ansible_port` if SSH isn't on 22.
- **Backups**: provider snapshot; copy the hand-made Caddy config and data (certificates), and
  ntfy's cache file if you want old messages: `ssh vps sudo tar czf - /etc/caddy /var/lib/caddy … > handmade-backup.tgz`.

### 2. Dry run

```sh
cd ansible
ansible-playbook deploy.yml -l vps --check --diff
```

Expect it to **stop at a port check**, e.g. `ntfy-vps needs 2586 …` or `caddy needs 80, 443 …`,
naming the hand-made process. That's the step 9 safety net doing its job.

On a first run, `--check` previews the host role's files (`/etc/…` diffs) and each stack's port
check. It stops each stack at its not-yet-created user and skips fail2ban and Alloy until they're
installed, printing a note for each (steps 6–8 explain why). After the first real run, `--check`
previews everything.

### 3. Switch (a quiet moment: ntfy on the VPS is down for a few minutes)

```sh
# on the VPS: stop the hand-made services, and keep them from starting at boot
ssh vps
#   docker compose -f <path> down       # or: systemctl disable --now caddy ntfy
#   sudo systemd-run --on-active=10min --unit=fw-undo nft delete table inet host_fw   # timed undo (step 5)

cd ansible
ansible-playbook deploy.yml -l vps
```

While the VPS is down, the router's HAProxy sends messages to the home server (if it's deployed
already). Nothing is lost; backfill copies them to the VPS later. That's the whole point of the
design in [docs/ntfy.md](https://github.com/CheStas/ntfy-self-host/blob/main/docs/ntfy.md).

### 4. Verify

```sh
curl -s https://<domain>/v1/health                 # {"healthy":true}
ssh vps sudo nft list table inet host_fw           # ssh, 80, 443, 443/udp
ntfy-send -t test servers "after switch-over"      # or curl with a token from clients.env
ssh -N -L 3000:127.0.0.1:3000 vps                  # Grafana: all targets up
```

Then `sudo systemctl stop fw-undo.timer` on the VPS, and update the senders' tokens.

### Rollback

```sh
ssh vps
u() { sudo -u "$1" XDG_RUNTIME_DIR=/run/user/$(id -u "$1") "${@:2}"; }
u caddy systemctl --user stop caddy
u ntfy systemctl --user stop ntfy
sudo nft delete table inet host_fw
# start the hand-made services again (docker compose up -d / systemctl start …)
```

The repo's stacks keep their data in `/srv/<user>/data`. Running `deploy.yml` again later picks up
where it left off.

### 5. Afterwards

- Home: a fresh Raspberry Pi OS 13 → `ansible-playbook deploy.yml -l home`.
- Router: HAProxy, as in [docs/ntfy.md](https://github.com/CheStas/ntfy-self-host/blob/main/docs/ntfy.md#router-haproxy-on-opnsense).
- From now on: [Maintain it](./maintain).
