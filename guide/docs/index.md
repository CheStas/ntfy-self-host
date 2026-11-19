# Ansible, step by step

This repo's [`ansible/`](https://github.com/CheStas/ntfy-self-host/tree/main/ansible) folder sets up
whole servers in one run: packages, firewall, SSH, fail2ban, a monitoring agent, and every container
stack as rootless Podman. That's a lot to take in at once. This guide builds the same thing in
**small steps**. Each step is a folder you can run on its own, against the real VPS, and clean up
afterwards.

## The big picture

```
 your machine                                   the VPS (or any Debian host)
┌──────────────────────────┐   SSH + Python   ┌───────────────────────────────────────┐
│ ansible-playbook site.yml│ ───────────────► │ nothing to install: Ansible copies    │
│                          │                  │ small Python programs over SSH, runs  │
│ inventory/  which hosts  │                  │ them, reads the result, deletes them  │
│ *.yml       what to do   │                  │                                       │
│ roles/      reusable sets│                  │ /etc/...        host settings         │
│ stacks/     compose files│                  │ /srv/<stack>/   one user per stack    │
└──────────────────────────┘                  │ ~/.config/containers/systemd/ units   │
                                              └───────────────────────────────────────┘
```

Ansible is **declarative**. You describe the state you want ("this file has this content",
"this package is installed"). Every task checks the current state first and only acts if it
differs. That's why a second run reports `changed=0`, and why re-running is always safe.

The finished config, which step 11 walks through, runs like this:

```
deploy.yml
 ├─ pre_tasks   checks before touching any host: secrets exist, stacks are valid
 ├─ role host   once per host: packages, firewall, SSH, fail2ban, monitoring agent
 └─ role stack  once per stack in host_vars/<host>.yml:
                user → files → Quadlet units (generated from docker-compose.yml) → restart if changed
```

## The steps

| # | Step | Touches the VPS | You learn |
|---|---|---|---|
| 0 | [Before you start](./00-before-you-start) | no | setup, snapshot, recording the current state |
| 1 | [Inventory](./01-inventory) | no (read only) | inventory, ad-hoc commands, facts |
| 2 | [First playbook: update the VPS](./02-first-playbook) | apt upgrade | plays, tasks, modules, `--check` |
| 3 | [Variables](./03-variables) | motd, packages, auto-updates | group_vars / host_vars, idempotency, `--diff` |
| 4 | [SSH](./04-ssh) | sshd drop-in | handlers, `validate`, `assert` |
| 5 | [Firewall](./05-firewall) | nftables | templates, loops |
| 6 | [Roles](./06-roles) | same as 3–5 + fail2ban | roles, defaults, `when` switches |
| 7 | [First container](./07-first-container) | user `demo`, one container | rootless Podman, Quadlet, `become_user` |
| 8 | [Stacks](./08-stacks) | two demo stacks | compose → Quadlet, `include_role` loop |
| 9 | [Safety nets & secrets](./09-safety-nets) | demo stacks | preflight checks, filter plugins, secrets |
| 10 | [Monitoring](./10-monitoring) (optional) | agent + monitoring stack | real stack from `stacks/`, `hostvars` |
| 11 | [The real config](./11-the-real-config) | everything | the switch-over |

Then [Maintain it](./maintain): everyday tasks and which file to edit for each. And
[Test without the VPS](./testing): how to check and reproduce anything locally before it reaches a host.

## How each step works

Every step folder (`guide/steps/NN-name/`) is **self-contained**: its own `ansible.cfg`,
inventory, playbook and roles. Some files are repeated between steps on purpose, so you can read
any step without the others. Every step page has the same parts:

1. **Check first**: look at the VPS by hand and make sure the step won't clash with what's running.
2. **Run**: `--check --diff` first (a preview that changes nothing), then for real.
3. **Try it**: change one small thing, re-run, and see that only that thing changes.
4. **Verify** on the VPS.
5. **Clean up** (optional): `ansible-playbook cleanup.yml` undoes the step.
6. **In the real config**: which `ansible/` files this step becomes.

::: tip Steps that build on each other
Steps don't need each other's results, with one exception. From step 5 on, it's fine to leave the
firewall in place: later steps don't open new public ports.
:::

## Words you'll meet

| Word | Meaning |
|---|---|
| control node | Your machine, where `ansible-playbook` runs. |
| managed node / host | A server Ansible configures over SSH. Needs only SSH and Python. |
| inventory | The list of hosts, plus variables per host or group. |
| module | One unit of work: `apt`, `copy`, `template`, `user`, `systemd_service`, … |
| task | One call of a module, with arguments and a name. |
| play | Hosts + tasks. A playbook (`*.yml`) is a list of plays. |
| handler | A task that runs only when another task changed something and notified it (e.g. reload sshd). |
| fact | Something Ansible found out about the host (OS, IPs, …), in `ansible_facts`. |
| role | A folder of tasks, handlers, templates and defaults, reused across playbooks and hosts. |
| idempotent | Running it twice gives the same result as running it once. Second run: `changed=0`. |
| Quadlet | Podman's systemd integration: a `.container` file becomes a systemd service. |
| stack | This repo's word for a folder with a `docker-compose.yml`, deployed under its own user. |

## Reading the guide

```sh
cd guide
npm install
npm run dev        # http://localhost:5173, reloads as you edit
```

The code on each page is pulled straight from the step folders, so what you read is what runs.
