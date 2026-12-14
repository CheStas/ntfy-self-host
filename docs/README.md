# Docs

| Doc | Contents |
|---|---|
| [architecture.md](architecture.md) | Hosts and stacks model, isolation, what `deploy.yml` and `upgrade.yml` do |
| [hosts.md](hosts.md) | Per-host specifics (VPS, home), sizing, adding a host |
| [ntfy.md](ntfy.md) | ntfy failover design (VPS primary, home backup, HAProxy on the router), setup, senders, phone |
| [opnsense-monit.md](opnsense-monit.md) | OPNsense Monit alerts → ntfy |
| [monitoring.md](monitoring.md) | Components, the agent on each host, alerts, probes, backups |
| [connectivity.md](connectivity.md) | Trust order, how home data reaches the VPS, admin access |
| [config-and-secrets.md](config-and-secrets.md) | Where config and secrets live; options for managing secrets |

Learning Ansible with this config: [the guide](../guide/docs/index.md).
