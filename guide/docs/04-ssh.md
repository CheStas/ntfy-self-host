# 4. SSH: handlers, validate, assert

**Goal:** key-only SSH logins, and no agent forwarding.
**New ideas:** `validate` (check a file before it goes live), **handlers** (reload only if
something changed), `assert` (stop before doing damage), `getent` / `stat` to look things up.

Folder: `guide/steps/04-ssh/`.

## Files

<<< @/../steps/04-ssh/site.yml

Three safety mechanisms, each worth knowing:

1. **`assert`** stops the play when a condition is false. Here: if the user you log in as has no
   `authorized_keys`, turning off passwords would lock you out, so the run stops before it gets there.
2. **`validate: /usr/sbin/sshd -t -f %s`**: Ansible writes the new content to a temp file, runs the
   command on it (`%s` = temp path), and only puts it in place if the command succeeds. A typo can
   never reach the live config.
3. **Handler + `notify`**: `notify: reload sshd` queues the handler *only if the task changed*.
   Handlers run once, at the end of the play. Without a handler you would reload sshd on every run,
   or forget to reload it.

Why a drop-in file in `sshd_config.d/` instead of editing `sshd_config`? Ansible owns the whole
file, the distribution's file stays untouched, and removing ours undoes everything.

## Check first

```sh
ssh vps 'sudo sshd -T | grep -Ei "^(passwordauthentication|permitrootlogin|allowagentforwarding) "'
ssh vps ls /etc/ssh/sshd_config.d/
ssh -o PreferredAuthentications=publickey vps true && echo "key login works"
```

- `key login works` must print. Otherwise the assert stops the run, and that's the right outcome.
- If a file sorts *before* `10-hardening.conf` (e.g. `05-something.conf`) and sets the same options,
  that file wins: sshd uses the **first** value it reads. Note it.

## Run

```sh
cd guide/steps/04-ssh
ansible-playbook site.yml --check --diff
ansible-playbook site.yml
```

At the end you'll see `RUNNING HANDLER [Reload sshd]`. Run it again: no change, so no handler.

::: tip Keep a session open
For anything touching SSH or the firewall: keep one `ssh vps` session open in another terminal
while you apply. A reload doesn't drop existing sessions, so you can always undo.
:::

## Try it

1. Change `X11Forwarding no` to `X11Forwarding yes` and run: the file changes and the handler runs.
   Change it back.
2. Make a typo (`PasswordAuthentication maybe`) and run: the task **fails at validate**, the live
   file is untouched, and no reload happens. Fix the typo.
3. Comment out the `notify:` line, change something, run: the file changes but sshd isn't
   reloaded, so the old settings stay active (`sshd -T` shows them). That's exactly the bug handlers
   prevent.

## Verify

```sh
ssh vps 'sudo sshd -T | grep -Ei "^(passwordauthentication|permitrootlogin|allowagentforwarding) "'
#   passwordauthentication no / permitrootlogin without-password / allowagentforwarding no
ssh -o PubkeyAuthentication=no vps true    # must now fail: "Permission denied (publickey)"
```

## Clean up

<<< @/../steps/04-ssh/cleanup.yml

```sh
ansible-playbook cleanup.yml
```

By hand: `rm /etc/ssh/sshd_config.d/10-hardening.conf && systemctl reload ssh`.

## In the real config

- [`ansible/roles/host/tasks/ssh.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/host/tasks/ssh.yml):
  the same tasks, plus a check that sshd exists at all.
- [`ansible/roles/host/handlers/main.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/host/handlers/main.yml):
  all the host's handlers in one place (step 6).
