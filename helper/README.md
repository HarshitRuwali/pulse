# pulse-helper

Lets the Pulse app restart the services you list on a machine, and nothing else. The protocol
is in [docs/SERVICE-HELPER.md](../docs/SERVICE-HELPER.md).

It is one Python file (3.9 or newer, standard library only) run as two systemd services:

| Service | Runs as | Does |
|---|---|---|
| `pulse-helper` | user `pulse-helper`, no privileges | Listens on the network, checks signatures, answers. Runs no commands. |
| `pulse-helper-restarter` | root, unix socket only | Checks each name against the list itself, reads status, restarts. |

Status is read by the restarter too, because `docker inspect` needs root. The request for it
takes no arguments.

## Install

On Debian 12 or 13, Ubuntu 24.04 or 26.04, or Raspberry Pi OS, from this folder:

```sh
./install.sh --listen 192.0.2.10:8787 --machine host-a            # dry run, changes nothing
sudo ./install.sh --apply --listen 192.0.2.10:8787 --machine host-a
```

Use the machine's own tailnet or LAN address, and the name Grafana uses for it. Add `--pair`
to print the pairing line at the end. Running it again updates the program and the units and
keeps the key, the config and the service list.

**LXC containers.** The mount sandboxing in the units needs `features: nesting=1` on an
unprivileged Proxmox container. Without it the services fail with `status=226/NAMESPACE`.
Turn nesting on, or install with `--without-mount-sandbox`, which adds a drop-in that switches
those protections off. To go back, run the installer again without that option.

To remove it: `sudo ./install.sh --apply --uninstall`. The key, the config and the service
list stay until you delete `/etc/pulse-helper` yourself.

## Configure

`/etc/pulse-helper/config`:

```text
listen=192.0.2.10:8787
listen=[2001:db8::1]:8787
machine=host-a
```

`listen` may repeat and takes IP addresses only. There is no default: with no address the
helper does not start. A wildcard such as `0.0.0.0` is refused unless the file also has
`allow_any_address=yes`. Restart `pulse-helper` after changing this file.

`/etc/pulse-helper/services` is what may be restarted:

```text
nginx.service
docker:plex
docker:nextcloud critical
```

One full `*.service` unit name or `docker:<container name>` a line, no patterns. `critical`
makes the app ask for the name to be typed. The file must belong to root and be writable by
root only, and so must its folder; otherwise every request is refused. It is read again for
every request, so changes need no restart. A line that is not valid is left out.

After editing either file:

```sh
sudo pulse-helper check
```

A restart counts as succeeded only if the command exits 0 and the service is still running,
without having started again, 3 seconds later. A one-shot unit that exits when done therefore
shows as failed. A restart command is given 180 seconds.

## Pair

```sh
sudo pulse-helper pair
```

Paste the line into the app. It contains the key, so treat it like a password. With several
addresses it uses the first that is not loopback; `--address <ip>:<port>` picks another, and is
required when listening on every address.

## Revoke

Each machine has one key, shared by every phone paired with it. To cut off all of them:

```sh
sudo rm /etc/pulse-helper/key
sudo pulse-helper init
sudo systemctl restart pulse-helper
sudo pulse-helper pair
```

Then paste the new line into the phones that should keep access.

## Audit log

```sh
journalctl -u pulse-helper-restarter          # every restart
journalctl -u pulse-helper                    # refused names, slowed addresses, errors
```

```text
audit: restart started peer=192.0.2.20 entry=docker:plex
audit: restart finished peer=192.0.2.20 entry=docker:plex result=succeeded
audit: restart refused peer=192.0.2.20 entry='other.service' result=not-listed
```

`peer` is what the network side reports. If that process were taken over, it could report any
address.

## Threat model

- **Someone who can reach the port but has no key** cannot list or restart anything. After 10
  bad signatures in a minute their address is slowed down. They can still keep the helper busy
  by flooding it, so do not expose it to the internet.
- **Someone who can read the traffic** sees service names and states. The key is never sent,
  and requests cannot be changed or replayed. Plain http is meant for a tailnet or trusted LAN.
  A restart also names the running helper's session, so one captured earlier is useless after
  the helper restarts and on any other machine.
- **Someone who has the key** (a lost or compromised phone) can see the list and restart what
  is on it, as often as they like. Revoke the key.
- **A flaw in the network side** gives the attacker the key and the ability to restart listed
  services. It runs without privileges, and the restarter checks every name itself.
- **The list is the limit.** Anything on it can be interrupted. Do not list what you could not
  afford to have restarted at a bad moment.

## Tests

No root, systemd or docker needed:

```sh
python3 -m unittest discover -s helper/tests
```
