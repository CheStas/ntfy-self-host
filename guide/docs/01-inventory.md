# 1. Inventory and ad-hoc commands

**Goal:** Ansible knows the VPS by name and can run things on it.
**New ideas:** inventory, `ansible.cfg`, ad-hoc commands, modules, facts.

Folder: `guide/steps/01-inventory/`. Nothing on the VPS changes.

## Files

`ansible.cfg` is read from the current folder. It tells every `ansible` command where the
inventory is, so you never have to type `-i inventory/hosts.yml`.

<<< @/../steps/01-inventory/ansible.cfg{ini}

The **inventory** lists hosts in groups. `all` always exists. `vps` is just a name; SSH resolves
it through `~/.ssh/config` (step 0).

<<< @/../steps/01-inventory/inventory/hosts.yml

## Check first

```sh
cd guide/steps/01-inventory
ansible-inventory --graph          # how Ansible sees your inventory
ssh vps true && echo ok
```

## Run

**Ad-hoc commands** run one module on hosts, without a playbook. That's handy for looking around.

```sh
ansible vps -m ping                  # module "ping": can Ansible log in and run Python?
ansible vps -a "uptime"              # default module "command": run a program
ansible vps -a "df -h /"
ansible vps -b -a "ss -tlnp"         # -b = become (sudo)
```

`ping` answering `"pong"` means SSH, the login and Python all work.

**Facts** are what Ansible finds out about a host: the OS, its IPs, memory, disks. Playbooks
gather them automatically and can use them, as `ansible_facts.distribution` for example.

```sh
ansible vps -m setup -a "filter=ansible_distribution*"
ansible vps -m setup -a "filter=ansible_default_ipv4"
ansible vps -m setup | less          # all of them
```

## Try it

1. Add a variable to the host and see Ansible pick it up:

   ```yaml
   # inventory/hosts.yml
       vps:
         greeting: hello from the inventory
   ```

   ```sh
   ansible-inventory --host vps                       # shows greeting
   ansible vps -m debug -a "var=greeting"             # debug runs locally, prints the variable
   ```

2. Add a group. Groups let you target several hosts at once, like `ansible webservers -m ping`:

   ```yaml
   all:
     children:
       servers:
         hosts:
           vps:
   ```

   `ansible servers -m ping` works now. Revert the change afterwards: later steps assume the plain
   file.

## Verify

`ansible vps -m ping` → `SUCCESS ... "ping": "pong"`.

Typical errors:

| Error | Cause |
|---|---|
| `UNREACHABLE ... Permission denied (publickey)` | SSH login: check `ssh vps` works without a password. |
| `UNREACHABLE ... Could not resolve hostname vps` | No `Host vps` entry in `~/.ssh/config`. |
| `MODULE FAILURE ... python: not found` | The host has no Python 3 (rare on Debian): `apt install python3`. |

## Clean up

Nothing to clean up.

## In the real config

- [`ansible/ansible.cfg`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/ansible.cfg):
  the same file, plus `force_handlers` (step 10).
- [`ansible/inventory/hosts.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/inventory/hosts.yml):
  two hosts, `home` and `vps`, with `ansible_host` instead of an SSH alias. Either way works.
  Keep the alias and delete the `ansible_host` lines if you prefer it.
