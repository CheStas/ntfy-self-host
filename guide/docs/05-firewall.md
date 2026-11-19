# 5. Firewall: templates and loops

**Goal:** an nftables firewall: SSH plus the ports you list are open; all other inbound traffic is dropped.
**New ideas:** `template` (a file with variables, `if` and `for`), `validate` with `nft -c`,
applying a risky change safely.

Folder: `guide/steps/05-firewall/`. This is the riskiest step: read *Check first* carefully.

## Files

The ports are data in the inventory. You don't edit the firewall file itself:

<<< @/../steps/05-firewall/inventory/host_vars/vps.yml

The **template** turns that data into `/etc/nftables.conf`. `{% for %}` loops over the list, and
`{{ }}` inserts values:

<<< @/../steps/05-firewall/templates/nftables.conf.j2{jinja}

- `table inet host_fw` / `delete table` / `table … { }`: replace only *our* table. Rules from
  Docker, fail2ban or anything else live in other tables and stay.
- `policy drop` on input: anything not accepted above is dropped.
- `ct state established,related accept`: replies to connections the VPS opened, like apt or DNS.
  It also keeps your current SSH session alive while the rules change.

<<< @/../steps/05-firewall/site.yml

- `check_mode: false` on *Find what listens on ssh_port*: under `--check`, Ansible **skips**
  `command` tasks, because it can't know whether a command would change something. This one only
  reads, and the assert after it needs its output, so it's marked to run under `--check` too.
  Without that, `--check` would fail at the assert.

## Check first

This is where `state-before.txt` from step 0 earns its keep.

```sh
ssh vps sudo ss -Htulpn | grep -v -E '127\.0\.0\.1|\[::1\]'     # listening on public addresses
ssh vps sudo nft list ruleset | head -50
ssh vps sudo ufw status 2>/dev/null
```

1. **Every public port that must stay reachable goes into `firewall_open_ports`.** Caddy:
   `80`, `443`, `443/udp`. Anything else the hand-made setup exposes, add it too.
2. **Ports published by rootful Docker** (`docker-proxy` in `ss`, or `ports:` in a compose file)
   don't go through the *input* chain. Docker forwards them through the *forward* chain, which
   this firewall doesn't define. So Docker-published ports keep working either way. Add them to
   the list anyway: it documents them.
3. **ufw active?** Then both firewalls must accept a packet. Ports open in ufw but missing from
   `firewall_open_ports` get dropped by ours.
4. **SSH port**: `ssh_port` must be the real one. The playbook checks that something listens there.

## Run, safely

Use a timed undo: if you lock yourself out, the rules remove themselves after 5 minutes.

```sh
cd guide/steps/05-firewall
ansible-playbook site.yml --check --diff          # read the diff of /etc/nftables.conf

# in a separate terminal, keep this open:
ssh vps
#   sudo systemd-run --on-active=5min --unit=fw-undo nft delete table inet host_fw

ansible-playbook site.yml
```

Then, from a **new** terminal:

```sh
ssh vps true && echo "ssh ok"
curl -sI https://<your ntfy domain>/v1/health | head -1     # Caddy still reachable
```

If both are fine, cancel the timed undo: `sudo systemctl stop fw-undo.timer`.
If not, wait 5 minutes, or run `sudo nft delete table inet host_fw` in the session you kept open.

## Try it

1. Add a port (e.g. `8443`), run with `--diff`: one line added to the file, then the handler
   reloads. `ssh vps sudo nft list table inet host_fw` shows it. Remove it again.
2. Put a typo in the template (`acept`). The task fails at `validate: nft -c`, and the live rules
   are untouched.
3. Set `ssh_port: 2200` and run. The assert stops the run before the firewall is written. Set it back.

## Verify

```sh
ssh vps sudo nft list table inet host_fw
ssh vps systemctl is-enabled nftables         # enabled: rules load at boot
```

From outside, a port that isn't listed is closed: `nc -vz -w3 <vps ip> 2586` times out. (If
2586 is only on `127.0.0.1`, it was never reachable from outside anyway.)

## Clean up

Later steps are fine with the firewall left in place. To remove it:

<<< @/../steps/05-firewall/cleanup.yml

```sh
ansible-playbook cleanup.yml
```

By hand: `nft delete table inet host_fw`, then `mv /etc/nftables.conf.before-guide /etc/nftables.conf`.
If nftables wasn't enabled before (`state-before.txt`), also run `systemctl disable nftables`.

## In the real config

- [`ansible/roles/host/tasks/firewall.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/host/tasks/firewall.yml)
  and [`templates/nftables.conf.j2`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/host/templates/nftables.conf.j2).
- The open ports aren't listed by hand there: they're **derived from the stacks' compose files**
  (step 9: `public_ports`). Ports bound to `127.0.0.1` are never opened.
- `firewall_port_sources` limits a port to some source addresses. Home: 8080 from the router only.
- It also has a `forward` chain with `policy drop`. That's fine with rootless Podman only, but it
  would cut off rootful Docker containers. See step 11.
