#!/bin/sh
# Prints what's on a host right now: listening ports, firewall, services, containers, SSH settings.
# Runs ON the host, as root. From the guide folder:
#   ssh vps 'sudo sh -s' < tools/state.sh > state-before.txt
#   ssh vps 'sudo sh -s' < tools/state.sh > state-after-05.txt && diff state-before.txt state-after-05.txt
# Read-only: changes nothing.
section() { printf '\n===== %s\n' "$1"; }

section "os";               . /etc/os-release; echo "$PRETTY_NAME"; uname -r
section "listening ports";  ss -Htulpn | sort -k5
section "nftables";         nft list ruleset 2>/dev/null || echo "(nft not installed)"
section "iptables";         iptables -S 2>/dev/null || echo "(iptables not installed)"
section "ufw";              ufw status 2>/dev/null || echo "(ufw not installed)"
section "running services"; systemctl list-units --type=service --state=running --no-pager --no-legend | awk '{print $1}'
section "docker";           docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' 2>/dev/null || echo "(docker not installed)"
section "podman (root)";    podman ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' 2>/dev/null || echo "(podman not installed)"
section "lingering users";  ls /var/lib/systemd/linger 2>/dev/null
section "users with /srv";  ls -l /srv 2>/dev/null
section "sshd effective";   sshd -T 2>/dev/null | grep -Ei '^(port|passwordauthentication|kbdinteractiveauthentication|permitrootlogin|allowagentforwarding|x11forwarding) '
section "sshd drop-ins";    ls -l /etc/ssh/sshd_config.d/ 2>/dev/null
section "fail2ban";         fail2ban-client status 2>/dev/null || echo "(fail2ban not running)"
section "motd";             cat /etc/motd 2>/dev/null
section "auto-upgrades";    cat /etc/apt/apt.conf.d/20auto-upgrades 2>/dev/null || echo "(none)"
section "sysctl";           sysctl net.ipv4.ip_unprivileged_port_start net.ipv4.ping_group_range
section "guide leftovers";  ls -d /etc/*.before-guide /etc/*/*.before-guide 2>/dev/null || echo "(none)"
