# Maintain it

Everyday tasks with the real config: what to edit, what to run, what restarts. All commands run
from `ansible/` unless noted.

**Rule of thumb:** edit files in the repo, never on the host. Then `ansible-playbook deploy.yml`
(add `-l <host>` for one host). Anything changed on the host by hand gets overwritten on the next run.

| Task | Edit | Run | What restarts |
|---|---|---|---|
| Preview any change | — | `ansible-playbook deploy.yml --check --diff` | nothing |
| Change a container version | `image:` tag in `stacks/<stack>/docker-compose.yml` | `deploy.yml` | that stack |
| Change ntfy settings | `stacks/ntfy-*/config.env` | `deploy.yml` | that ntfy |
| Add a site to Caddy | `stacks/caddy/Caddyfile.j2` | `deploy.yml -l vps` | caddy |
| Add a stack | new `stacks/<name>/docker-compose.yml` (+ `stack.yml` if needed), add `<name>` to `stacks:` in `host_vars/<host>.yml` | `deploy.yml -l <host>` | the new stack; the firewall opens its public ports |
| Remove a stack | take it out of `stacks:` | `remove.yml -l <host> -e stack=<name>`, then `deploy.yml -l <host>` | its containers stop; data moved to `/srv/removed/` (or deleted with `-e purge=true`); firewall ports close on the deploy |
| Rename a stack | see [below](#remove-rename-start-over) | | |
| Remove a service from a stack | delete it from the compose file | `deploy.yml` | stack; the removed unit is stopped and deleted |
| Add a sender | append `publisher:tk_…:name` to `NTFY_AUTH_TOKENS` in **both** `stacks/ntfy-*/secrets.env` | `deploy.yml` | both ntfy |
| Open a port to some sources only | `firewall_port_sources: {8080: [192.168.1.1]}` in `host_vars/<host>.yml` | `deploy.yml -l <host>` | firewall reload |
| Turn a host feature off | `firewall_enabled` / `ssh_harden` / `fail2ban_enabled` in `host_vars/<host>.yml` | `deploy.yml -l <host>` | — (turning off doesn't uninstall) |
| Add a host | `inventory/hosts.yml` + `inventory/host_vars/<host>.yml` with `stacks:` | `deploy.yml -l <host>` | — |
| Change an alert, probe or retention | `stacks/monitoring/…`, or `probes_*`, `dns_*` in `group_vars/all/main.yml` | `deploy.yml -l vps` | monitoring (+ agents if their config changed) |
| Change the Grafana dashboard | `tools/make-dashboards.mjs`, then `node tools/make-dashboards.mjs` (repo root) | `deploy.yml -l vps` | monitoring |
| OS updates | — | `ansible-playbook upgrade.yml` | reboot if needed, one host at a time |

## Remove, rename, start over {#remove-rename-start-over}

`deploy.yml` only ever *adds and updates*: a stack you take out of `stacks:` keeps running. Removing
is a separate, explicit job, done by [`ansible/remove.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/remove.yml):

```sh
# 1. take <name> out of stacks: in inventory/host_vars/<host>.yml
ansible-playbook remove.yml -l vps -e stack=kuma --check    # preview
ansible-playbook remove.yml -l vps -e stack=kuma            # stop, delete user, move data aside
ansible-playbook deploy.yml -l vps                          # close its ports, update the agent
```

- It **refuses** if the stack is still listed (the next deploy would bring it back), or if another
  stack on the host shares its user (both ntfy stacks use `ntfy`).
- Data is **moved**, not deleted: `/srv/<user>` → `/srv/removed/<user>-<time>`. Add `-e purge=true`
  to delete it.
- The user's home, with its units, images and containers, is always deleted.

**Rename a stack** (`old` → `new`): the user name, `/srv/<user>` and the ports go with the name.
The new stack's port check would refuse while `old` still holds its ports, so remove first:

1. Rename the folder `stacks/old` → `stacks/new`, and the entry in `stacks:`.
2. `ansible-playbook remove.yml -l <host> -e stack=old`. Its folder is gone now, so if `old` had
   its own `user:` in `stack.yml`, also pass `-e stack_user=<that user>`.
3. `ansible-playbook deploy.yml -l <host>`.
4. Keep the data: stop the new stack (`u new systemctl --user stop <service>`), copy
   `/srv/removed/old-*/data/…` into `/srv/new/data/`, `chown -R new: /srv/new/data`, start it again.
   This works when the containers write as the stack user (`userns_mode: keep-id`, as in
   monitoring). Files written as other container users may need a different owner.

**Start over completely**: for one stack, `remove.yml -e purge=true` and then deploy again. For a
whole host, the common way with Ansible is to **rebuild, not undo**: reinstall the OS or restore
the provider snapshot, then run `deploy.yml`. The playbook *is* the documentation of the host, so
a fresh host is back in minutes. That only works for hosts where nothing lives outside the repo,
so not yet for a VPS with hand-made services.

### Approaches to removing, and why this one

| Approach | How | Trade-off |
|---|---|---|
| **Explicit removal playbook** (this repo) | `remove.yml -e stack=x` | Nothing disappears by accident; you have to remember to run it. |
| Declarative `state: absent` | inventory lists `removed_stacks: [x]`, every deploy makes sure they're gone | The history stays in git, but the list grows and needs pruning. |
| Prune | deploy removes every stack user that isn't listed (like `kubectl apply --prune`) | Fully declarative, but a typo or a wrong `-l` deletes a running stack and its data. |
| Rebuild | new host from scratch, then deploy | The cleanest result; needs all state in the repo or in backups. |

The explicit playbook fits a small setup with data you care about best: removal is rare, and
should be a deliberate act.

## Looking at a host

```sh
ssh vps
u() { sudo -u "$1" XDG_RUNTIME_DIR=/run/user/$(id -u "$1") "${@:2}"; }   # run as a stack user

u ntfy systemctl --user status ntfy             # VPS stacks/users: ntfy, monitoring, kuma, caddy
u ntfy podman ps
u ntfy podman logs ntfy
u monitoring journalctl --user -u prometheus -f
u caddy systemctl --user restart caddy          # stop/start with systemctl; "podman stop" counts as a crash
sudo nft list table inet host_fw
sudo fail2ban-client status sshd
```

Ad-hoc from your machine (step 1):

```sh
ansible all -a "uptime"
ansible vps -b -a "ss -tlnp"
ansible all -b -m apt -a "update_cache=true" --check
```

## When a run fails

| Message | Meaning, what to do |
|---|---|
| `secrets.yml is missing; run ./init.sh first` | Fresh clone: run `./init.sh` in the repo root. |
| `unsupported compose key 'x' (extend container.j2)` | The template doesn't translate that key. Remove it, or add it to `container.j2` **and** `SUPPORTED_KEYS` in `filter_plugins/stacks.py`. |
| `… is referenced but missing (only ./data/... is created on the host)` | A `volumes:`/`env_file:` path doesn't exist in the stack folder (or as `.j2`). |
| `two stacks use the same user` / `both bind tcp/…` | Two stacks on one host clash; change `user:` in `stack.yml` or the port. |
| `<stack> needs N, but they're in use by something other than user …` | Another process holds the port; the message names it. Stop it, re-run. |
| `has no ~/.ssh/authorized_keys` | Add your key (`ssh-copy-id`) before SSH hardening can apply. |
| `Needs a Debian 13 (trixie) based OS` | Podman on older Debian has no Quadlet. |
| `UNREACHABLE` | SSH: try `ssh <host>` by hand. |

A failed run is safe to re-run: every task checks the current state, and the restart marker
makes sure a half-applied stack restarts.

## Practising safely

The step folders under `guide/steps/` keep working: try a new Ansible idea there first, with
`--check --diff` and the step's `cleanup.yml`, before changing `ansible/`.
