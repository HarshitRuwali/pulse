#!/usr/bin/env bash
# Installs pulse-helper. A dry run unless --apply is given.
#
#   ./install.sh                                  # show what would happen
#   sudo ./install.sh --apply --listen 192.0.2.10:8787 --machine host-a --pair
#   sudo ./install.sh --apply --uninstall
#
# --listen and --machine only fill a config that does not exist yet. The key, the
# config and the service list are never overwritten.
# --without-mount-sandbox is for LXC containers without features: nesting=1.
set -euo pipefail

usage() {
  echo "usage: install.sh [--apply] [--uninstall] [--pair] [--listen <ip>:<port>] [--machine <name>] [--without-mount-sandbox]"
}

apply=no uninstall=no pair=no mounts=yes listen='' machine=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) apply=yes ;;
    --uninstall) uninstall=yes ;;
    --pair) pair=yes ;;
    --without-mount-sandbox) mounts=no ;;
    --listen) listen="${2:?--listen needs <ip>:<port>}"; shift ;;
    --machine) machine="${2:?--machine needs a name}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

# These go into the config file as they are, so nothing that could add a line.
if [[ -n "$listen" && ! "$listen" =~ ^[][0-9A-Fa-f:.]+$ ]]; then
  echo "--listen must be <ip>:<port>" >&2; exit 2
fi
if [[ -n "$machine" && ! "$machine" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "--machine may use letters, digits, dot, underscore and hyphen" >&2; exit 2
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
program=/usr/local/bin/pulse-helper
etc=/etc/pulse-helper
units=/etc/systemd/system
services=(pulse-helper-restarter.service pulse-helper.service)

run() {
  if [[ $apply == yes ]]; then
    "$@"
  else
    printf 'would run:'; printf ' %q' "$@"; printf '\n'
  fi
}

# Write stdin to a new file with a mode. An existing file is left alone.
create() {
  local path=$1 mode=$2 content
  content=$(cat)
  if [[ -e "$path" || -L "$path" ]]; then
    echo "keeping $path"
  elif [[ $apply == yes ]]; then
    (umask 077; printf '%s\n' "$content" >"$path")
    chmod "$mode" "$path"
    echo "created $path"
  else
    echo "would create $path (mode $mode)"
  fi
}

if [[ $apply == yes && $(id -u) -ne 0 ]]; then
  echo "--apply needs root" >&2; exit 1
fi

if [[ $uninstall == yes ]]; then
  for unit in pulse-helper.service pulse-helper-restarter.service; do
    if [[ -e $units/$unit ]]; then run systemctl disable --now "$unit"; fi
    run rm -f "$units/$unit" "$units/$unit.d/no-mount-sandbox.conf"
    if [[ -d $units/$unit.d ]]; then run rmdir --ignore-fail-on-non-empty "$units/$unit.d"; fi
  done
  run rm -f "$program"
  run systemctl daemon-reload
  echo "Kept $etc (key, config, service list) and the user pulse-helper."
  echo "To remove them too: rm -r $etc && userdel pulse-helper"
  exit 0
fi

if ! /usr/bin/python3 -I -c 'import sys; sys.exit(sys.version_info < (3, 9))'; then
  echo "/usr/bin/python3 3.9 or newer is needed" >&2; exit 1
fi

if ! id -u pulse-helper >/dev/null 2>&1; then
  if getent group pulse-helper >/dev/null 2>&1; then group=(--gid pulse-helper); else group=(--user-group); fi
  run useradd --system "${group[@]}" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin pulse-helper
fi

run install -d -o root -g root -m 0755 "$etc"
run install -o root -g root -m 0755 "$here/pulse-helper" "$program"
for unit in "${services[@]}"; do
  run install -o root -g root -m 0644 "$here/systemd/$unit" "$units/$unit"
  if [[ $mounts == no ]]; then
    run install -d -o root -g root -m 0755 "$units/$unit.d"
    create "$units/$unit.d/no-mount-sandbox.conf" 0644 <<'DROPIN'
[Service]
ProtectSystem=no
ProtectHome=no
PrivateTmp=no
PrivateDevices=no
ProtectKernelTunables=no
ProtectKernelModules=no
ProtectControlGroups=no
DROPIN
  elif [[ -e "$units/$unit.d/no-mount-sandbox.conf" ]]; then
    run rm -f "$units/$unit.d/no-mount-sandbox.conf"
  fi
done

listen_line='#listen=192.0.2.10:8787'
if [[ -n "$listen" ]]; then listen_line="listen=$listen"; fi
machine_line='#machine=host-a'
if [[ -n "$machine" ]]; then machine_line="machine=$machine"; fi
create "$etc/config" 0644 <<CONFIG
# One listen line for each address: a tailnet or LAN address of this machine.
$listen_line
# The name Grafana uses for this machine.
$machine_line
CONFIG

create "$etc/services" 0644 <<'LIST'
# What the Pulse app may restart, one a line. Only root may write this file.
#nginx.service
#docker:plex
#docker:nextcloud critical
LIST

run "$program" init
run systemctl daemon-reload

# Start only once the config names an address and a machine.
if [[ $apply == yes ]]; then
  if "$program" check; then ready=yes; else ready=no; fi
  if grep -q '^listen=' "$etc/config" && grep -q '^machine=' "$etc/config"; then
    run systemctl enable "${services[@]}"
    run systemctl restart "${services[@]}"
  else
    echo "Edit $etc/config, then: systemctl enable --now ${services[*]}"
    ready=no
  fi
  [[ $ready == yes ]] || echo "Fix what is listed above; 'pulse-helper check' shows it again."
else
  run systemctl enable "${services[@]}"
  run systemctl restart "${services[@]}"
fi

if [[ $pair == yes ]]; then
  run "$program" pair
else
  echo "To pair the app: sudo pulse-helper pair"
fi
if [[ $apply == no ]]; then echo "Dry run: nothing was changed. Add --apply to do it."; fi
