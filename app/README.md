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
python3 -m unittest discover -s ../helper/tests
```

## Layout

| Folder | What |
|---|---|
| `src/core` | Grafana client, parsing, charts, units. No UI and no device access |
| `src/extensions` | Things the app can act on: Proxmox VE, and services through [the helper](../helper/README.md) |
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

**1. Look only.** Every machine shows "view only" in the app.

```bash
pveum role add PulseViewer --privs "VM.Audit"
pveum role add PulseOperator --privs "VM.Audit VM.PowerMgmt"
pveum user add pulse@pve --comment "Pulse phone app"
pveum user token add pulse@pve phone --privsep 1     # prints the secret once
pveum acl modify /vms --users pulse@pve --roles PulseViewer
pveum acl modify /vms --tokens 'pulse@pve!phone' --roles PulseViewer
```

In the app: Settings, Proxmox VE, with the token ID `pulse@pve!phone`.

**2. One machine.** The buttons appear on that machine only.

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

To revoke it: `pveum user token remove pulse@pve phone`.
