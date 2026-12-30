# Pulse

An iPhone app for the machines you watch with Grafana: fleet health, charts for each host, alerts,
your existing dashboards drawn natively, logs, and home screen widgets. Extensions add things to do
about what you see:

| Extension | What it adds |
|---|---|
| Proxmox VE | Start, reboot, shut down and force stop VMs and containers |
| Services | Restart systemd units and Docker containers you listed, through a [small helper](helper/README.md) |
| Hermes | Ask your own agent why an alert fires and how to fix it |

There is no account and no server in between: the phone talks to your own systems, with tokens kept
in its Keychain. "Look around with example data" shows the whole app without any server.

- The app: [app/](app/README.md), built with NitroUI. Start there to build, test or connect it.
- What it does and why: [docs/PRD.md](docs/PRD.md).

Pulse is not affiliated with Grafana Labs or Proxmox Server Solutions.

# The earlier SwiftUI app

The rest of this page is about the version in `Pulse/`: Grafana only, read-only, and kept until the
app above has replaced it.

## Requirements

- Xcode 16 or later, iOS 17 or later. No third-party packages.
- A Grafana reachable from the phone (for example over Tailscale), with Prometheus
  (node_exporter metrics) and optionally Loki as datasources.

## Set up the project

```bash
scripts/install-hooks.sh                              # commit checks, once per clone
cp Config/Local.example.xcconfig Config/Local.xcconfig # then set your team and bundle prefix
open Pulse.xcodeproj
```

`Config/Local.xcconfig` is ignored by git. Without it the app still builds for the
simulator with the placeholder bundle prefix `com.example`.

Build and test from the command line:

```bash
xcodebuild -project Pulse.xcodeproj -scheme Pulse -destination 'generic/platform=iOS Simulator' build
xcodebuild -project Pulse.xcodeproj -scheme Pulse -destination 'platform=iOS Simulator,name=iPhone 16' test
```

To install on a phone, connect it, pick it as the run destination in Xcode and press Run.
A free Apple account signs the app for 7 days; a paid developer account for a year.

## Connect it to Grafana

1. In Grafana: Administration > Users and access > Service accounts > Add service account,
   role **Viewer**. Add a token and copy it.
2. In the app: enter the Grafana address you open in Safari, paste the token, and set the
   label that names your machines (`host` by default; a stock node_exporter setup uses
   `instance`).

The token is stored in the iOS Keychain on this device only. App Transport Security
allows plain `http` only to IP addresses, single-word names and `.local` names, and the
app refuses `http` for any other address. Use `https` for a full name (for example
`tailscale serve`, or a reverse proxy whose CA the phone trusts).

## Rules for changes

- Nothing hard-coded: no addresses, host names, datasource or dashboard IDs, tokens or
  team IDs in code, tests or docs. Use `example.com`, `192.0.2.x` and names like `host-a`.
  `scripts/check-hardcoded.sh` enforces this in the pre-commit hook.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/); the
  `commit-msg` hook enforces it.
- Read-only until the v2 design in the PRD is agreed.

## License

Apache License 2.0, see [LICENSE](LICENSE). Bundled fonts keep their own licenses, next to the font files.
