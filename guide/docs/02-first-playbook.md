# 2. First playbook: update the VPS

**Goal:** install all pending updates on the VPS with one command, and know whether it needs a reboot.
**New ideas:** play, task, module, `become`, `register`, `when`, `--check`, the play recap.

Folder: `guide/steps/02-first-playbook/`.

## Files

<<< @/../steps/02-first-playbook/site.yml

How to read it:

- **Play** (`- name: Update the VPS`): *which hosts* (`hosts: vps`) and *what to do* (`tasks:`).
- **Task**: a `name` (shown in the output) plus **one module** with its arguments.
  `ansible.builtin.apt` is the module; `update_cache`, `upgrade`, … are its arguments. Every module
  is documented: `ansible-doc ansible.builtin.apt`.
- **`become: true`**: run as root via sudo.
- **`register`**: save a task's result in a variable. `upgrade.changed` and
  `reboot_required.stat.exists` come from those results.
- **`when`**: run the task only if the condition is true; otherwise it shows as `skipping`.
- **`vars`** plus `-e reboot=true`: a default that the command line can override. Values from `-e`
  always win.

## Check first

```sh
ssh vps apt list --upgradable 2>/dev/null | head -30
```

::: warning Live services
An upgrade can restart services: Docker if you use it, Caddy if it came from apt. That interrupts
ntfy for a few seconds. Run it at a quiet moment. The playbook never reboots unless you pass
`-e reboot=true`.
:::

## Run

```sh
cd guide/steps/02-first-playbook
ansible-playbook site.yml --check     # dry run: would anything change?
ansible-playbook site.yml
```

The output has one line per task and host:

| Status | Meaning |
|---|---|
| `ok` | Already in the wanted state; nothing done. |
| `changed` | Ansible changed something. |
| `skipping` | Its `when` was false. |
| `failed` | Error; the play stops for that host. |

The last block is the **recap**: `ok=5 changed=1 unreachable=0 failed=0 skipped=1 …`.

`--check` asks every module "what *would* you do?" without doing it. Not every module can answer
exactly: here apt reports `changed` if anything would be upgraded.

## Try it

1. Run it again right away. "Upgrade all packages" is now `ok`: there is nothing left to upgrade.
   That's **idempotency**: the playbook describes a state, and a second run has nothing to do.
2. Add `-v` (or `-vvv`) to see each module's full result, the same data `register` stores.
3. If it says a reboot is needed and now is a good time: `ansible-playbook site.yml -e reboot=true`.

## Verify

```sh
ssh vps apt list --upgradable 2>/dev/null     # empty, or only held-back packages
ssh vps ls /var/run/reboot-required           # exists = reboot pending
```

## Clean up

Nothing to undo: updates are meant to stay.

## In the real config

[`ansible/upgrade.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/upgrade.yml)
is this playbook plus:

- `serial: 1`, `max_fail_percentage: 0`: one host at a time, stop at the first failure. The two
  ntfy servers back each other up, so they must never be down at the same time.
- It reboots whenever needed (no flag), then **waits until every stack is healthy** before moving
  on to the next host.
- It removes unused container images afterwards.

The security updates themselves also install daily via `unattended-upgrades`, which step 3 turns on.
