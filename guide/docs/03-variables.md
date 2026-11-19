# 3. Variables and idempotency

**Goal:** manage a few small things on the VPS from variables: a package list, the login
message (`/etc/motd`), automatic security updates. Then change a variable and watch only that item change.
**New ideas:** `group_vars` / `host_vars`, precedence, `--diff`, `copy`, loops, `changed=0`.

Folder: `guide/steps/03-variables/`.

## Files

Variables live **next to the inventory**, in files Ansible finds by name:

```
inventory/
  hosts.yml
  group_vars/all.yml     every host in group "all"
  host_vars/vps.yml      only host "vps": wins over group_vars
```

<<< @/../steps/03-variables/inventory/group_vars/all.yml

<<< @/../steps/03-variables/inventory/host_vars/vps.yml

So `motd_title` is `"vps: managed by Ansible"` on the VPS. A second host without a host_vars file
would get the group value. The full precedence order has many levels. The ones that matter here,
lowest first: role defaults (step 6) → group_vars → host_vars → `vars:` in the play → `-e` on the
command line.

<<< @/../steps/03-variables/site.yml

- `{{ ... }}` is **Jinja**: it inserts a variable. It works in any value.
- `copy` with `content:` writes a file. It writes only if the content or mode differs, so
  `changed` means "the file really changed".
- `loop:` runs a task once per item; `item` is the current one. With `register`, the results are
  in `originals.results`, one per item.
- The first two tasks keep the original files as `*.before-guide`, so the clean-up can restore
  them. That's for this guide only; the real config doesn't do it.

## Check first

```sh
ssh vps cat /etc/motd
ssh vps cat /etc/apt/apt.conf.d/20auto-upgrades          # Debian often already has this
ssh vps 'dpkg -l curl htop unattended-upgrades | tail -3'
```

These files only affect the login message and nightly security updates. Nothing that's running
uses them.

## Run

```sh
cd guide/steps/03-variables
ansible-playbook site.yml --check --diff
ansible-playbook site.yml
ansible-playbook site.yml            # again
```

`--diff` shows each file change as a diff, before (`--check`) or as it happens. The second run
should end with `changed=0`: nothing left to do.

## Try it

1. Change `motd_title` in `inventory/host_vars/vps.yml`, then:

   ```sh
   ansible-playbook site.yml --diff
   ```

   Exactly one task is `changed` (Message of the day), and the diff shows the one line.
   `ssh vps` shows the new message at login.

2. Delete `motd_title` from `host_vars/vps.yml`. Now the `group_vars/all.yml` value is used:
   precedence at work.

3. Add a package to `base_packages` (e.g. `tree`) and run. Remove it from the list and run again:
   the package **stays installed**. Ansible only manages what you describe. "Not in the list" doesn't
   mean "remove". To remove it you would write `state: absent`.

4. Override from the command line: `ansible-playbook site.yml -e motd_title="hi" --check --diff`.

## Verify

```sh
ssh vps cat /etc/motd /etc/apt/apt.conf.d/20auto-upgrades
ssh vps ls /etc/motd.before-guide        # the original, kept for clean-up
```

## Clean up

<<< @/../steps/03-variables/cleanup.yml

```sh
ansible-playbook cleanup.yml
```

By hand: `mv /etc/motd.before-guide /etc/motd`, and the same for `20auto-upgrades` (or delete it if
there is no `.before-guide` copy).

## In the real config

- [`ansible/roles/host/tasks/main.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/host/tasks/main.yml):
  "Install base packages" (Podman and friends) and "Enable automatic security updates".
- [`ansible/inventory/group_vars/all/main.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/inventory/group_vars/all/main.yml)
  and [`host_vars/`](https://github.com/CheStas/ntfy-self-host/tree/main/ansible/inventory/host_vars):
  the same split. `group_vars/all/` is a folder there: Ansible reads every file in it, so the
  secrets can live in their own gitignored `secrets.yml` (step 9).
