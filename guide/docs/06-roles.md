# 6. Roles

**Goal:** turn steps 3–5 into one reusable **role**, add fail2ban, and switch parts on and off per host.
**New ideas:** role layout, `defaults/`, `import_tasks`, `when` on a whole file, refactoring
without changing the result.

Folder: `guide/steps/06-roles/`.

## Why roles

Steps 3–5 each had one playbook with everything inline. With more hosts and more parts, that
turns into one huge file. A **role** is a folder with a fixed layout. Ansible knows where to look
in it, so the playbook shrinks to "apply role `host`":

```
roles/host/
  defaults/main.yml      variables with their default values (lowest precedence)
  tasks/main.yml         entry point; pulls in the other task files
  tasks/firewall.yml     step 5
  tasks/ssh.yml          step 4
  tasks/fail2ban.yml     new
  tasks/originals.yml    guide only: keep originals for clean-up
  handlers/main.yml      all handlers of the role
  templates/             nftables.conf.j2 (no path needed: a role looks here)
```

## Files

<<< @/../steps/06-roles/site.yml

The inventory now only holds **what differs from the defaults**:

<<< @/../steps/06-roles/inventory/host_vars/vps.yml

<<< @/../steps/06-roles/roles/host/defaults/main.yml

<<< @/../steps/06-roles/roles/host/tasks/main.yml

`import_tasks` with `when` adds the condition to *every* task in that file. With
`fail2ban_enabled: false` they all show as `skipping`.

The new part, fail2ban:

<<< @/../steps/06-roles/roles/host/tasks/fail2ban.yml

<<< @/../steps/06-roles/roles/host/handlers/main.yml

## Check first

```sh
ssh vps systemctl is-active fail2ban          # already running? then see below
ssh vps ls /etc/fail2ban/jail.d/ 2>/dev/null
```

If fail2ban is already installed and configured by hand, our `90-ansible.local` is read **after**
its files, so our `[sshd]` settings win. Nothing else changes.

Firewall ports and `ssh_port`: same as step 5, in `inventory/host_vars/vps.yml`.

## Run

```sh
cd guide/steps/06-roles
ansible-playbook site.yml --check --diff
ansible-playbook site.yml
```

::: info `--check` and things not installed yet
Under `--check`, *Install fail2ban* only reports that it *would* install it. fail2ban is still
missing, so writing its jail file and starting it would fail. Those tasks are skipped while
`--check` runs and fail2ban isn't installed yet (`when: not (ansible_check_mode and fail2ban_pkg is changed)`),
and a debug line says so. After the first real run, `--check` previews them too. That's a general
limit of `--check`: it can't preview steps that depend on an earlier change it didn't make.
:::

If steps 3–5 are still applied, **only fail2ban shows `changed`**. Everything else is `ok`, because
the files are byte-for-byte the same. That's the point of a refactor: a new layout and the same
result. If you cleaned up 3–5, everything is created again.

## Try it

1. Set `fail2ban_enabled: false` in `host_vars/vps.yml` and run: all fail2ban tasks show `skipping`.
   Turning a feature *off* doesn't *uninstall* it, though. Ansible only does what the tasks say.
2. Run only one part with **tags**: add `tags: [firewall]` to the `import_tasks: firewall.yml`
   entry in `tasks/main.yml` (next to its `when:`), then run
   `ansible-playbook site.yml --tags firewall`. Only the firewall tasks run.
3. See every task the role would run, without running anything: `ansible-playbook site.yml --list-tasks`.

## Verify

```sh
ssh vps sudo fail2ban-client status sshd
ssh vps sudo nft list tables                 # host_fw, plus fail2ban's own table once something is banned
```

## Clean up

Undoes steps 3–6 in one go (same files):

<<< @/../steps/06-roles/cleanup.yml

To remove fail2ban itself: `apt purge fail2ban`, but only if it wasn't there before (`state-before.txt`).

## In the real config

[`ansible/roles/host/`](https://github.com/CheStas/ntfy-self-host/tree/main/ansible/roles/host)
has the same layout. The differences:

- Defaults live in [`group_vars/all/main.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/inventory/group_vars/all/main.yml)
  instead of `defaults/main.yml`: one file to read for every setting.
- `fail2ban.yml` also has a jail for wrong tokens on Caddy's `/_ingest` endpoint, enabled only on
  the host that runs Caddy.
- `main.yml` also checks the OS version, sets sysctls for rootless containers, and installs the
  monitoring agent (`alloy.yml`, step 10).
