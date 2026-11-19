# 0. Before you start

**Goal:** be able to reach the VPS with one short name, have a way back if something goes wrong,
and have a record of what runs there today.

Nothing on the VPS changes in this step.

## Control node vs managed node

Ansible runs **on your machine** (the *control node*). The VPS (a *managed node*) needs no agent:
only SSH and Python, both preinstalled on Debian. For every task, Ansible copies a small Python
program over SSH, runs it, reads its JSON result and deletes it.

## Install

```sh
# Fedora: sudo dnf install ansible-core      Debian/Ubuntu: sudo apt install ansible-core
# anywhere: pipx install ansible-core
ansible --version          # core 2.18 or newer (steps 8+ use meta: end_role)
node --version             # 18+; only needed to read this guide (npm run dev)
```

Only `ansible-core` is needed. This repo uses only the built-in modules (`ansible.builtin.*`),
no collections.

## One name for the VPS: `~/.ssh/config`

Every step's inventory just says `vps`. The address, the user and the key come from your SSH
config, so you set them once here, not in ten step folders:

```ssh-config
# ~/.ssh/config
Host vps
    HostName 203.0.113.10          # your VPS IP or DNS name
    User root                      # or your sudo user
    IdentityFile ~/.ssh/id_ed25519
    # Port 2222                    # if sshd isn't on 22 (then also set ssh_port in steps 5-6)
```

```sh
ssh vps true && echo ok      # must work without a password prompt
```

::: details Connecting as a sudo user instead of root
Ansible uses `sudo` for every task (`become: true`). If your user needs a password for sudo, add
`-K` to every `ansible-playbook` command (Ansible asks once). If it doesn't (`NOPASSWD`), nothing
changes.
:::

## A way back: snapshot

Take a snapshot of the VPS in your provider's panel now. Every step also has a clean-up, but a
snapshot also covers mistakes the clean-ups don't know about.

## Record what's there today

`guide/tools/state.sh` prints the VPS state that the steps touch: listening ports, firewall rules,
running services and containers, SSH settings. It only reads.

<<< @/../tools/state.sh{sh}

```sh
cd guide
ssh vps 'sudo sh -s' < tools/state.sh > state-before.txt      # gitignored
```

Later, after any step, record again and compare:

```sh
ssh vps 'sudo sh -s' < tools/state.sh > state-after-05.txt
diff state-before.txt state-after-05.txt
```

### What to look for in `state-before.txt`

| Section | Why it matters |
|---|---|
| **os** | Steps 7–11 need Debian 13 (trixie) for Podman 5 with Quadlet. Steps 1–6 work on Debian 12 too. |
| **listening ports** | Anything on `0.0.0.0` / `*` / `[::]` is reachable from outside. Step 5's firewall must keep these open, so write them down (Caddy: 80, 443, 443/udp). |
| **nftables / iptables / ufw** | An existing firewall stays and keeps working: both have to accept a packet. Note if ufw is active. |
| **docker** | If the hand-made Caddy or ntfy run under Docker, keep that in mind for step 11 (see there). |
| **sshd effective** | Step 4 sets key-only login. Your current login must already use a key. |
| **8081–8083, 9090, 9093, 3000, 3100, 9882** | The ports the demo steps use, all on `127.0.0.1`. They must be free. |
