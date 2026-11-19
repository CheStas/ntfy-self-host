# Jinja filters for reading compose files. Ansible plugins have to be Python.
import os
import re


def _port_spec(spec):
    """'80:80' | '127.0.0.1:9090:9090' | '443:443/udp' -> dict, or None for container-only ports."""
    spec, _, proto = str(spec).partition('/')
    parts = spec.rsplit(':', 2)
    if len(parts) == 1:
        return None  # "8080": random host port, nothing to reserve
    ip = parts[0].strip('[]') if len(parts) == 3 else ''
    return {
        'port': int(parts[-2].split('-')[0]),
        'proto': proto or 'tcp',
        'public': ip not in ('127.0.0.1', '::1', 'localhost'),
    }


def stack_ports(compose, meta=None):
    """Host ports a stack binds: compose `ports` (bridge-networked services) plus stack.yml
    `host_ports` (services with network_mode: host bind directly, e.g. "443/udp")."""
    out = []
    for svc in ((compose or {}).get('services') or {}).values():
        if svc.get('network_mode') != 'host':
            out += [p for p in map(_port_spec, svc.get('ports') or []) if p]
    for p in (meta or {}).get('host_ports') or []:
        port, _, proto = str(p).partition('/')
        out.append({'port': int(port), 'proto': proto or 'tcp', 'public': True})
    return out


SUPPORTED_KEYS = {'image', 'command', 'restart', 'env_file', 'environment', 'volumes', 'ports',
                  'healthcheck', 'depends_on', 'user', 'userns_mode', 'network_mode', 'sysctls'}


def stack_problems(defs):
    """Checks the stacks of one host; returns a list of human-readable problems (empty = fine)."""
    defs = list(defs)
    problems = []
    users = [d['user'] for d in defs]
    for u in {u for u in users if users.count(u) > 1}:
        problems.append(f"two stacks use the same user '{u}'")
    seen = {}
    for d in defs:
        for p in d['ports']:  # the real config also reserves the podman-exporter port (step 10)
            key = f"{p['proto']}/{p['port']}"
            if key in seen and seen[key] != d['name']:
                problems.append(f"{seen[key]} and {d['name']} both bind {key}")
            seen[key] = d['name']
    for d in defs:
        for name, svc in (d['compose'].get('services') or {}).items():
            for k in sorted(set(svc) - SUPPORTED_KEYS):
                problems.append(f"{d['name']}/{name}: unsupported compose key '{k}' (extend container.j2)")
            envs = svc.get('env_file') or []
            envs = [envs] if isinstance(envs, str) else envs
            mounts = [str(v).split(':')[0] for v in svc.get('volumes') or []]
            for p in envs + [m for m in mounts if m.startswith('./')]:
                rel = re.sub(r'^\./', '', p)
                if rel == 'data' or rel.startswith('data/'):
                    continue
                path = os.path.join(d['dir'], rel)
                if not os.path.exists(path) and not os.path.isfile(path + '.j2'):
                    problems.append(f"{d['name']}/{rel} is referenced but missing "
                                    "(only ./data/... is created on the host)")
    return problems


def dotenv_unquote(text):
    """podman --env-file takes values literally, docker compose strips quotes: KEY='v' -> KEY=v."""
    return re.sub(r"""(?m)^([A-Za-z_]\w*)=(['"])(.*)\2[ \t]*$""", r'\1=\3', text)


class FilterModule:
    def filters(self):
        return {'stack_ports': stack_ports, 'stack_problems': stack_problems,
                'dotenv_unquote': dotenv_unquote}
