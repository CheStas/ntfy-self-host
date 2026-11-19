# Test without the VPS

Every bug fixed in this guide so far was found and reproduced **without touching the VPS**,
using the tools on this page, ordered from cheapest to closest to the real thing. Each level
catches problems the one before it can't.

| Level | What | Catches | Touches |
|---|---|---|---|
| 1 | [Syntax and structure](#_1-syntax-and-structure) | YAML errors, unknown keywords, wrong file layout | nothing |
| 2 | [Render without connecting](#_2-render-without-connecting) | template errors, wrong values, a unit Podman would reject | your disk (gitignored folder) |
| 3 | [Run the container locally](#_3-run-the-container-locally) | app config errors, healthchecks, ports | local Podman |
| 4 | [`--check` against your own machine](#_4-check-against-your-own-machine) | bugs in the playbook logic under `--check` | nothing (preview only) |
| 5 | [A throwaway VM](#_5-a-throwaway-vm) | everything: the real OS, users, systemd, firewall | a VM you delete afterwards |
| 6 | The real target | — | the VPS: `--check --diff` first, then the [state diff](./00-before-you-start#record-what-s-there-today) |

## 1. Syntax and structure

```sh
cd guide/steps/09-safety-nets          # or ansible/
ansible-playbook site.yml --syntax-check
ansible-playbook site.yml --list-tasks    # every task that would run, in order
ansible-inventory --host vps              # every variable vps ends up with (precedence resolved)
```

`--syntax-check` parses the YAML and the playbook structure. It doesn't check module arguments or
variable values, which is what the next levels are for.

## 2. Render without connecting

**One template, in any step folder.** `debug` is an *action that runs on your machine*, so an
ad-hoc call with a `lookup` renders a template with the host's inventory variables and never
connects to the host:

```sh
cd guide/steps/05-firewall
ansible vps -m debug -a "msg={{ lookup('template', 'templates/nftables.conf.j2').splitlines() }}"

cd ../08-stacks
ansible vps -m debug -a "msg={{ (lookup('file', 'stacks/hello/docker-compose.yml') | from_yaml).services }}"
```

**Everything, for the real config.** [`ansible/render.yml`](https://github.com/CheStas/ntfy-self-host/blob/main/ansible/render.yml)
writes every file `deploy.yml` would put on a host into `ansible/rendered/<host>/` (gitignored):
the firewall, the agent config, each stack's files and its Quadlet units. If Podman is installed
locally, it also runs **`quadlet -dryrun`** on the units. That's the same converter systemd runs on
the host, so a key it doesn't know fails here, not on the VPS.

```sh
cd ansible
ansible-playbook render.yml -l vps
ls -R rendered/vps
cat rendered/vps/home/monitoring/.config/containers/systemd/quadlet-dryrun.txt   # the podman run commands
```

See what a change does before deploying it:

```sh
ansible-playbook render.yml && cp -r rendered rendered.before
# … edit a compose file, a template, a variable …
ansible-playbook render.yml && diff -r rendered.before rendered
```

It needs the secrets from `./init.sh`, like `deploy.yml`. Host facts aren't gathered, so the
values that come from facts (the IPs the DNS probes compare against) are empty in the output.

## 3. Run the container locally

The dry run prints the exact `podman run` command systemd would execute. Run the same container on
your machine to see whether the application itself is happy: its config, its healthcheck, its ports.

**Example: the hello restart failure in step 9.** `Job for web.service failed` on the VPS, with
the container flapping. Locally:

```sh
T=$(mktemp -d) && mkdir $T/conf
# the config the VPS gets: the template module with -c local writes it on YOUR machine,
# using vps's inventory variables (your token from secrets.yml)
cd guide/steps/09-safety-nets
ansible vps -c local -m template -a "src=stacks/hello/conf/secret-default.conf.j2 dest=$T/conf/secret-default.conf"

podman run -d --rm --name hello-test -p 127.0.0.1:18083:80 -v $T/conf:/etc/nginx/conf.d:ro,Z \
  --health-cmd "wget -q -O /dev/null http://127.0.0.1/health" docker.io/library/nginx:1.29-alpine
podman healthcheck run hello-test && echo healthy        # the check systemd waits for
curl -s 127.0.0.1:18083                                  # token needed
podman logs hello-test                                   # nginx's own complaints, if any
podman rm -f hello-test
```

With nginx on port 88 and the check still asking port 80, `podman healthcheck run` fails at once.
That's the loop seen on the VPS, found in a minute.

## 4. `--check` against your own machine

To debug the **playbook logic** (variables, loops, conditions, what happens under `--check`), run
the role against your own machine with `connection: local`, as a preview only. Make the stack user
*your own login*, and the role takes the "user already exists" path without creating anything.

**Example: the step 9 `--check --diff` crash** (`can only concatenate list (not "UndefinedMarker")`):

```sh
T=$(mktemp -d) && cp -r guide/steps/09-safety-nets/. $T && cd $T
echo "user: $(id -un)" > stacks/whoami/stack.yml       # whoami → an existing user (you)
sed -i 's/8082:80/18082:80/' stacks/whoami/docker-compose.yml   # ports free on your machine
cat > local.yml <<'EOF'
- hosts: vps
  connection: local        # run on this machine
  become: false            # as you: no sudo, so nothing outside your home can change
  vars: {stacks: [hello, whoami], hello_token: x}   # hello = a user that doesn't exist
  pre_tasks:
    - ansible.builtin.import_tasks: tasks/load_stacks.yml
  tasks:
    - ansible.builtin.include_role: {name: stack}
      loop: "{{ stacks }}"
      loop_control: {loop_var: stack}
EOF
ansible-playbook local.yml --check --diff
```

This covers both preview paths: `hello` must stop at *New stack user under --check*, and `whoami`
must reach the end with `failed=0`.

::: danger Only ever with `--check`
Without `--check` this really runs: it creates users, writes units and starts containers, all on
your machine. `become: false` stops most of it (no root), but don't rely on that.
:::

The site playbooks themselves can't run locally: they install packages with `apt`, and your
machine isn't Debian. That's why the harness above calls the role directly.

## 5. A throwaway VM

The only level that tests *everything*: the real OS, users, lingering, systemd, nftables. Common choices:

| Option | How | Notes |
|---|---|---|
| A second cheap VPS, or a snapshot | create, test, delete or restore | closest to production; costs a little |
| Local VM from a cloud image | Debian 13 `genericcloud` qcow2 + `virt-install --import --cloud-init …` (libvirt) | free, fast; cloud-init puts your SSH key in |
| Vagrant | `vagrant init debian/trixie64 && vagrant up` | one command; needs Vagrant + a provider |
| Incus / LXD VMs | `incus launch images:debian/13 test --vm` | lightweight. Use `--vm`, not a container: containers don't behave like a host for systemd and firewalls |

Then add it to the inventory next to `vps` and target only it:

```yaml
# inventory/hosts.yml
    test:
      ansible_host: 192.168.122.50     # the VM
```

```sh
ansible-playbook site.yml -l test            # a step folder, or ansible/deploy.yml
ansible-playbook site.yml -l test            # again: must show changed=0 (idempotency)
ansible-playbook site.yml -l test --check    # and the preview must not fail
```

These three runs are what professional Ansible test setups automate. **Molecule** is the standard
framework: it creates the VM or container, applies the role ("converge"), applies it again and
fails if anything changed ("idempotence"), runs your checks ("verify"), and deletes everything.
Worth it once roles are shared or changed often. For one repo and two hosts, a VM and the three
commands above do the same job.

## Debugging a failing run

| Want | Use |
|---|---|
| The full module result of each task | `-v`; `-vvv` adds connection details |
| Start at the task that failed | `--start-at-task "hello: restart services"` |
| Confirm each task before it runs | `--step` |
| Inspect variables at the failure | `ANSIBLE_ENABLE_TASK_DEBUGGER=true ansible-playbook …`, then `p task_vars['user']`, `p result` |
| A service that won't start | on the host as the stack user: `systemctl --user status <svc>`, `journalctl --user -u <svc> -n 50`, `podman healthcheck run <name>` |
