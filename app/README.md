# Pulse app

A phone app for Grafana that can also act on what it shows. NitroUI 0.7.0, TypeScript, with a
small Swift module. Why and what next: [docs/PRD.md](../docs/PRD.md).

## Build

Needs an Apple Silicon Mac with Xcode 27 and [Bun](https://bun.sh).

```bash
cp Config/Local.example.xcconfig Config/Local.xcconfig   # your team and bundle prefix
bun install
bun run ios --device <simulator-UDID>                     # or open ios/NitroUI.xcodeproj
```

`Config/Local.xcconfig` is ignored by git. A free Apple account signs the app for 7 days.

## Test

```bash
bun test test        # everything: logic, and the whole app mounted against fake servers
bun run typecheck
bun tools/fake-grafana.ts 3000    # try the app with invented data, token example-token
bun tools/fake-proxmox.ts 8006    # prints its token
bun tools/fake-helper.ts 8765     # prints its pairing line
bun tools/fake-hermes.ts 9900     # prints its token
python3 -m unittest discover -s ../helper/tests
```

## Layout

| Folder | What |
|---|---|
| `src/core` | Grafana client, parsing, charts, units. No UI and no device access |
| `src/extensions` | Things the app can act on: Proxmox VE, and services through [the helper](../helper/README.md). Hermes answers questions about alerts |
| `src/demo` | Example data for "Look around", also behind the fake servers |
| `src/state` | Settings, secrets, running actions, loading |
| `src/screens`, `src/ui`, `src/theme` | Pages, components and the four themes |
| `Modules/PulseKit` | Swift: Keychain, Face ID, haptics, text field, chart, touchable |
| `ios/PulseWidgets` | Home and lock screen widgets. They only show what the app saved |
| `ios/NitroUI/AlertWatch.swift` | Background alert check and notifications |

## Connect Proxmox

Pulse needs an API token that may see guests and change their power state, and nothing else. Run
these as root on a Proxmox node. Going in steps means nothing can be stopped until you have seen
that the app reads your machines correctly.

**1. Look only.** The app shows every machine with its charts, hardware and snapshots. The buttons are
there but locked, and tapping one shows the commands below with your own token filled in.

```bash
pveum role add PulseViewer --privs "VM.Audit"
pveum role add PulseOperator --privs "VM.Audit VM.PowerMgmt"
pveum user add pulse@pve --comment "Pulse phone app"
pveum user token add pulse@pve phone --privsep 1     # prints the secret once
pveum acl modify /vms --users pulse@pve --roles PulseViewer
pveum acl modify /vms --tokens 'pulse@pve!phone' --roles PulseViewer
```

In the app: Settings, Proxmox VE, with the token ID `pulse@pve!phone`.

**2. One machine.** Its buttons unlock by themselves, on that machine only.

```bash
pveum acl modify /vms/<vmid> --users pulse@pve --roles PulseOperator
pveum acl modify /vms/<vmid> --tokens 'pulse@pve!phone' --roles PulseOperator
```

**3. All of them.** First give the tag `critical` to machines your phone's own connection depends
on (router, DNS, VPN, reverse proxy): the app then asks for their name before an action.

```bash
pveum acl modify /vms --users pulse@pve --roles PulseOperator
pveum acl modify /vms --tokens 'pulse@pve!phone' --roles PulseOperator
```

**Then, in the app:** Fleet, tap a machine: Reboot, Shut down and Force stop (or Start) are at the top.
The round power button on a card goes straight there. An alert about a machine has the same buttons on
its own page. Machines that Grafana has no metrics for are at the end of Fleet.

Pulse finds the machine by itself when its name in Proxmox is the same as in Grafana's host label. If the
names differ, open it on Fleet and tap Choose machine once.

To revoke it: `pveum user token remove pulse@pve phone`.

## Connect Hermes

On an alert's page, Pulse can ask a [Hermes](https://github.com/NousResearch/hermes-agent) agent why
it fires and how to fix it. It uses Hermes' own A2A server; nothing else is installed. In that
agent's `.env`:

```bash
A2A_PORT=9900                                # this is what turns the server on
A2A_HOST=<its Tailscale IP>                  # never a public address
A2A_PEER_TOKENS=pulse:<a new random token>   # added to the peers already there, with a comma
A2A_TRUSTED_PEERS=pulse                      # the same
A2A_REPLY_TIMEOUT=900                        # an investigation can outlast the default 5 minutes
```

Restart its gateway. In the app: Settings, Hermes, with `http://<its Tailscale IP>:9900` and the token.
Plain http is accepted only for a Tailscale address, and Pulse sends nothing there while Tailscale
is off. Https, for example with `tailscale serve`, is the better choice where you can.

To cut the phone off, remove `pulse:...` from `A2A_PEER_TOKENS` and restart the gateway.

**What the token can do.** Pulse only ever asks for an investigation and tells the agent to change
nothing, but A2A tokens have no limits of their own: whoever holds this one can ask the agent for
anything it is able to do. Give Pulse an agent whose tools and credentials can only read.
