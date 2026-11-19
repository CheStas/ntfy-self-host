# 9. Safety nets and secrets

**Goal:** the real config's stack role, with all its checks, on demo stacks. Watch it **refuse**
to deploy something that would clash with the hand-made Caddy.
**New ideas:** checks before touching any host, filter plugins (Python for Jinja), checking port
ownership with `ss`, secrets in a gitignored file, `no_log`, a restart marker.

Folder: `guide/steps/09-safety-nets/`. From here on, the step folders hold copies of the **real**
files: `roles/stack/`, `tasks/load_stacks.yml` and `filter_plugins/stacks.py`, with only the
podman-exporter left out (step 10 adds it back).

## What can go wrong, and what stops it

| Problem | Caught by | When |
|---|---|---|
| A compose key the template doesn't translate (e.g. `container_name`) would be silently ignored | `stack_problems` filter | before touching any host |
| A file referenced in `volumes:` / `env_file:` doesn't exist | `stack_problems` | before touching any host |
| Two stacks on a host use the same user or port | `stack_problems` | before touching any host |
| A port is already taken on the host: hand-made Caddy, an old compose stack, nginx | `ss` check in the stack role | before that stack is touched |
| Secrets weren't created | `assert` in `site.yml` | first task |
| The run fails after files changed but before the restart: next run would see "no change" | restart marker | next run |

## Files

<<< @/../steps/09-safety-nets/site.yml

### Checks before any change: `load_stacks.yml` + a filter plugin

<<< @/../steps/09-safety-nets/tasks/load_stacks.yml

`stack_ports` and `stack_problems` are **filter plugins**: Python functions that Jinja can call
like built-in filters (`value | stack_problems`). Ansible loads them from `filter_plugins/` (set in
`ansible.cfg`). Checks like "list every port of every service" are a few lines of Python, but would
be unreadable in Jinja.

<<< @/../steps/09-safety-nets/filter_plugins/stacks.py{python}

### Is the port free?

In [`roles/stack/tasks/main.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/roles/stack/tasks/main.yml),
first block: for each port of the stack, `ss -Hlnpe sport = :PORT` lists the listeners with their
uid. A listener owned by the stack's own user is fine: that's its own container on a re-run.
Anything else stops the run and names the process.

### Secrets

`inventory/group_vars/all/secrets.yml` is **gitignored** (the repo's `.gitignore` has `secrets.yml`).
Ansible loads every file in `group_vars/all/`, so its variables are available like any other.

<<< @/../steps/09-safety-nets/inventory/group_vars/all/secrets.yml.example{yaml}

The `hello` stack renders the token into its nginx config. Files ending in `.j2` are rendered
with inventory variables. "secret" in the file name means mode `0600` and `no_log` (Ansible prints
`censored` instead of the content):

<<< @/../steps/09-safety-nets/stacks/hello/conf/secret-default.conf.j2{nginx}

<<< @/../steps/09-safety-nets/stacks/hello/docker-compose.yml

The `healthcheck:` becomes `HealthCmd=` + `Notify=healthy` in the unit. systemd considers the
service started only once the container is healthy, and an unhealthy container gets killed and
restarted.

::: warning A healthcheck that can't pass breaks the start
If the check never succeeds, the container is killed over and over, and Ansible's *restart
services* fails with `Job for web.service failed because the control process exited with error code`,
even though `curl` sometimes gets an answer in between kills. A classic cause: the check calls
`localhost`, which inside the container may resolve to `::1` (IPv6), while the server listens on
IPv4 only. That's why the config has `listen [::]:80;` and the check uses `127.0.0.1`. To debug:
`journalctl --user -u web` as the stack user, and `podman healthcheck run web`.
:::

### The restart marker

Step 8 restarted a stack when a task in *this run* changed something. If a run copies new files
and then fails (network drop, Ctrl-C), the next run sees the files already in place: `ok`, so no
restart, and the old config keeps running. The real role writes `/srv/<user>/.restart-pending`
when anything changes and deletes it only *after* the restart. A marker left over from an
interrupted run makes the next run restart the stack.

## Check first

```sh
ssh vps sudo ss -Htlnp '( sport = :8082 or sport = :8083 )'   # empty, or held by users whoami/hello (step 8)
ssh vps sudo ss -Htlnp sport = :80                             # the hand-made Caddy: needed for the demo
```

## Run

```sh
cd guide/steps/09-safety-nets
cp inventory/group_vars/all/secrets.yml.example inventory/group_vars/all/secrets.yml
sed -i "s/change-me/$(openssl rand -hex 16)/" inventory/group_vars/all/secrets.yml
ansible-playbook site.yml
```

```sh
TOKEN=$(sed -n 's/^hello_token: "\(.*\)"/\1/p' inventory/group_vars/all/secrets.yml)
ssh vps curl -s 127.0.0.1:8083                                         # token needed
ssh vps curl -s -H "'Authorization: Bearer $TOKEN'" 127.0.0.1:8083     # hello from step 9…
```

If step 8 is still deployed, the same users take over its stacks: whoami gets the new name, and
hello switches from the HTML page to the token check.

## Try it: make it refuse

1. **Port conflict.** Add `port80-demo` to `stacks:` in `inventory/host_vars/vps.yml` and run.
   whoami and hello are `ok`. Then:

   ```
   TASK [port80-demo: ports must be free or held by port80-demo]
   fatal: [vps]: FAILED! => port80-demo needs 80, but they're in use by something other than
   user 'port80-demo'. Stop it first (old compose/docker stack, …), then re-run:
   0.0.0.0:80 … users:(("caddy",pid=…)) uid:0 …
   ```

   The user `port80-demo` was looked up but **nothing was created**, because the check runs first.
   The hand-made Caddy is untouched. Remove the name from the list again.

   ::: info If *Check first* showed nothing on port 80
   Docker with `userland-proxy: false` publishes ports through NAT rules only, with no listening
   process, so `ss` can't see them. The check would pass, and the container would then fail to
   start: rootless Podman isn't allowed to bind ports below 1024. Don't deploy it in that case;
   just read along. Step 11 deals with Docker.
   :::

2. **Unsupported key.** Uncomment `container_name: whoami` in `stacks/whoami/docker-compose.yml`, run:

   ```
   fatal: [vps]: FAILED! => vps: whoami/whoami: unsupported compose key 'container_name' (extend container.j2)
   ```

   This fails in `load_stacks.yml`, before *anything* is touched on the host. Comment it out again.

3. **Missing file.** Add `- ./missing.conf:/x` to hello's `volumes:` and run: the check stops the
   run with "hello/missing.conf is referenced but missing". Remove the line.

4. **No secrets.** Rename `secrets.yml` away and run: the very first task fails with instructions.

5. **Restart marker.** Change `WHOAMI_NAME` and press Ctrl-C right after `whoami: a container unit
   per compose service` shows `changed`. `ssh vps sudo ls /srv/whoami/.restart-pending` shows the
   marker. Run again: whoami restarts although no file changed in this run.

6. **Healthcheck catches a half-done change.** Move hello to container port 88: change `listen 80`
   / `listen [::]:80` in `conf/secret-default.conf.j2` and the mapping to `127.0.0.1:8083:88` in
   `docker-compose.yml`, but leave the healthcheck alone. Run. *hello: restart services* fails with
   `Job for web.service failed`, because the check still asks port 80, where nothing listens now.
   So the container is killed again and again. Three places must agree: `listen`, `ports:` and the
   healthcheck URL. Fix it with `http://127.0.0.1:88/health` and run again, or put everything back to 80.

## Verify

```sh
ssh vps 'sudo -u hello XDG_RUNTIME_DIR=/run/user/$(id -u hello) systemctl --user status web'   # active = healthy
ssh vps sudo ls -l /srv/hello/conf/                  # secret-default.conf, -rw------- (0600)
```

## Clean up

<<< @/../steps/09-safety-nets/cleanup.yml

```sh
ansible-playbook cleanup.yml
```

## In the real config

- Identical files: [`roles/stack/`](https://github.com/CheStas/ntfy-self-host/tree/main/ansible/roles/stack),
  [`tasks/load_stacks.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/tasks/load_stacks.yml),
  [`filter_plugins/stacks.py`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/filter_plugins/stacks.py),
  plus podman-exporter (step 10).
- Secrets: [`init.sh`](https://github.com/CheStas/ntfy-self-host/blob/main/init.sh) generates
  `ansible/inventory/group_vars/all/secrets.yml` and the ntfy `secrets.env` files. You never write
  them by hand.
- `deploy.yml`'s first task is the same `assert` that secrets exist.
- The real host role uses `public_ports` (from `load_stacks.yml`) to open the firewall. Ports on
  `127.0.0.1` are never opened.
