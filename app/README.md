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
```

## Layout

| Folder | What |
|---|---|
| `src/core` | Grafana client, parsing, charts, units. No UI and no device access |
| `src/extensions` | Things the app can act on. Proxmox VE is the first |
| `src/state` | Settings, secrets, running actions, loading |
| `src/screens`, `src/ui`, `src/theme` | Pages, components and the four themes |
| `Modules/PulseKit` | Swift: Keychain, Face ID, haptics, text field, chart, touchable |
| `ios/NitroUI/AlertWatch.swift` | Background alert check and notifications |

## Connect Proxmox

Pulse needs an API token that may see guests and change their power state, and nothing else. As
root on a Proxmox node:

```bash
pveum role add PulseOperator --privs "VM.Audit VM.PowerMgmt"
pveum user add pulse@pve --comment "Pulse phone app"
pveum user token add pulse@pve phone --privsep 1
pveum acl modify /vms --users pulse@pve --roles PulseOperator
pveum acl modify /vms --tokens 'pulse@pve!phone' --roles PulseOperator
```

The third command prints the secret once. In the app: Settings, Proxmox VE, with the token ID
`pulse@pve!phone`. To limit it to some guests, give the role on `/vms/<vmid>` instead of `/vms`.
To revoke it: `pveum user token remove pulse@pve phone`.

Guests tagged `critical` in Proxmox also need their name typed before an action.
