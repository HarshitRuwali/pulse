# Pulse: product requirements

Working name. Status: v1 works in SwiftUI on `fix/review-findings`; the app is being rebuilt in
NitroUI under `app/`, and the SwiftUI code goes once the new app matches it.

## Problem

Grafana's web UI is hard to use on a phone, and seeing a problem there is only half the job:
fixing it means opening another tool. Native Grafana viewers exist, and so do Proxmox apps. No
app found so far (App Store search, 2026-12-22) puts the two together.

**Pulse is a phone app for Grafana that can also act on what it shows.** See that a host is
down, open it, reboot it.

## Who it is for

One operator of a self-hosted fleet (Proxmox VMs, LXC containers, Raspberry Pis, bare
metal) monitored with Grafana, Prometheus with node_exporter metrics, and Loki, who checks
on it from an iPhone over a private network such as Tailscale.

## Goals for v1 (read-only)

1. Answer "is anything wrong?" in one glance: hosts up or down, firing alerts, the busiest
   hosts.
2. Show any host in detail: CPU, memory, root disk, network, load, uptime, over 1 h to 7 d.
3. Show what is firing and why: labels, summary, runbook link, how long it has been firing.
4. Open the existing Grafana dashboards and read them natively: time series, stats,
   gauges, tables, text, with variable pickers and time ranges sized for a phone.
5. Read a host's logs, or any LogQL query, with level colouring and search.
6. Configure once in the app: no addresses, names, datasource IDs or tokens in the code.

## Non-goals for v1

- Changing anything: no reboot, stop, restart, silence or alert edits. The token should
  hold the Grafana Viewer role, so the app could not change anything even if it tried.
- Editing dashboards, or rendering every Grafana panel type. Unsupported panels link to
  Grafana.
- Instant push. The app checks for alerts in the background and notifies, but iOS decides when.
  Push needs a relay server and comes with the App Store release.
- iPad layouts.

## How it works

The app talks only to Grafana's HTTP API, with a service account token sent as a bearer
header. Prometheus and Loki are queried through Grafana's datasource proxy, so no new
server, port or credential is needed. Hosts, datasources and dashboards are discovered at
runtime:

| Need | Grafana endpoint |
|---|---|
| Connection check, version | `/api/health`, `/api/search?limit=1` |
| Datasources | `/api/datasources`, falling back to `/api/frontend/settings` |
| Metrics | `/api/datasources/proxy/uid/<prometheus>/api/v1/query`, `query_range`, label values |
| Logs | `/api/datasources/proxy/uid/<loki>/loki/api/v1/query_range` |
| Alerts | `/api/prometheus/grafana/api/v1/rules`, asking only for firing, pending and broken rules |
| Dashboards | `/api/search?type=dash-db`, `/api/dashboards/uid/<uid>` |

Hosts are the values of one Prometheus label (`host` by default, configurable, e.g.
`instance`) on `node_uname_info` over the last 30 days. A host is up while it still reports that
metric and its `up` series are not all 0, so one failed side exporter does not mark it down.
The app remembers every host it has seen, per server and host label, so a host that has been
silent for longer than that stays on the Fleet screen as "Not reporting" until it is forgotten
with a swipe. Signing out forgets them all.

Settings (Grafana URL, host label, datasource choice, refresh interval, appearance) live in
UserDefaults. Appearance is System by default, or always light or dark. Connect picks the default Prometheus and Loki datasources, keeps an earlier
choice while Grafana still lists it, and Settings lets the user pick another. The token lives
in the Keychain, readable only on this device after first unlock, and is never put in a URL
or a log.

## Requirements that hold for every version

- Nothing hard-coded: `scripts/check-hardcoded.sh` runs as a pre-commit hook and fails on
  real IP addresses, tailnet or LAN names, tokens, email addresses and team IDs.
- Personal build settings (Apple team, bundle prefix) live in the git-ignored
  `Config/Local.xcconfig`.
- Conventional Commits, enforced by the `commit-msg` hook.
- One failing panel, chart or query never blanks a screen.

## Published app

- One TypeScript codebase in NitroUI for iOS and Android, released on the App Store first.
- Works with any Grafana and any Proxmox VE: nothing assumes one particular homelab.
- Independent of Grafana Labs and Proxmox, and says so. The app name does not contain either
  trademark. The trademark policies must be read before the store listing is written.

## Extensions

The core is the Grafana app. An extension adds a system that can be acted on. Each one is a
folder in `app/src/extensions/<id>` that provides:

- a manifest: id, name, the settings it needs, and which of them are secrets;
- a way to match a Grafana host to one of its own resources, by name, with a manual override;
- sections for the host screen, and actions with a risk level.

Extensions are compiled into the app and switched on by the user. They cannot be downloaded at
run time, because the App Store does not allow an app to fetch code that adds features. Others
can add one with a pull request.

### Proxmox VE, the first extension

It calls the Proxmox API directly with an API token the user creates, so there is no server to
run. Proxmox enforces what the token may do and records each task in its own log.

| Action | Proxmox call | Risk |
|---|---|---|
| Start | `status/start` | normal |
| Reboot | `status/reboot` | disruptive |
| Shut down | `status/shutdown` | disruptive |
| Force stop | `status/stop` | destructive: can lose unsaved data |

- The token needs `VM.Audit`, `VM.PowerMgmt` and `VM.Snapshot`. It is kept in the Keychain and is
  separate from the Grafana token.
- Every action needs Face ID (or the device passcode) and a confirmation that names the guest.
- Guests with a protected tag (`critical` by default, configurable) also need their name typed,
  with a warning that the phone may lose its own connection.
- The hypervisor itself is never rebooted from the app.
- Controls live on Fleet, not in Settings. A host's page starts with its buttons, its card has a power
  button, and guests Grafana has no metrics for are listed on Fleet too. The page of a Proxmox node
  lists the guests on it. An alert's page has the buttons of the machine the alert is about.
- A host and a guest are matched by name. Two candidates mean no match, and the person can choose.
- Guests are never deleted from the app: that needs more rights than `VM.PowerMgmt` and cannot be undone.
- A guest's page shows the last hour, its hardware and its snapshots. `VM.Audit` is enough for that.
- Before reboot, shut down or force stop, the app takes a snapshot first (toggleable, on by
  default). A VM's snapshot carries its RAM (`vmstate=1`); a container's is files only. If the
  snapshot fails, the power action is not sent. Snapshots are never restored or deleted from
  the app. `VM.Snapshot` is checked separately, and a locked snapshot says so.
- Silencing an alert mutes one instance, on all its labels, for 1 hour, 8 hours, until 8 am
  tomorrow or until end of day. The Grafana token therefore needs Editor, not Viewer. A
  silenced alert is still firing: the app badges it, it does not hide it.
- The app asks Proxmox what the token may do. Buttons that are not allowed stay visible but locked,
  and lead to the exact commands that unlock them. Proxmox enforces it; the app never changes
  permissions itself.
- The app follows the task Proxmox returns and shows its real result, not just "sent".

### Restarting a service

Its own extension, `services`, with a small helper on each machine: Proxmox could only do it by
running arbitrary commands as root in the guest, and not at all for containers. The helper
restarts systemd units and Docker containers that root listed on that machine. Requests are
signed, cannot be replayed, and never carry the key. Design: [SERVICE-HELPER.md](SERVICE-HELPER.md).

## Triage

An alert says that something is wrong, not what to do. An extension that provides `triage` instead
of `controls` answers questions about alerts. The first is `hermes`, over A2A 1.0.

- The question holds the alert's name, state, labels and annotations, and tells the agent to
  investigate and change nothing. The answer is a verdict, the cause and the steps to fix it.
- An answer takes minutes. The question is sent once under a conversation id made by the app, and
  the answer is looked up by that id, so a locked phone or a closed app loses nothing.
- The app never turns an answer into an action. The person reads it and acts through the controls.
- What the agent could do is decided on its side. See "Connect Hermes" in the app's README.

## Around the core

- **Widgets** for the home and lock screen show the same sentence as Fleet and when it was read.
  They hold no token and never contact a server.
- **Favourites** come first on Fleet and Boards. **History** lists what was done from this phone.
- **Offline**: the last machines and alerts stay on the phone and are shown with their age.
- **Example data**: the whole app can be tried without a server, also for App Store review.
- Text follows the size chosen in iOS. Holding a chart reads its values at that time.

## Milestones

1. NitroUI app: core client ported with its tests, Keychain and Face ID module.
2. Screens at parity with SwiftUI: Fleet, Host, Alerts, Dashboards, Logs, Settings, dark mode.
3. Extension interface and the Proxmox extension, tested against a fake Proxmox first.
4. On the owner's iPhone. Then remove the SwiftUI app.
5. Service restart extension, widgets, favourites, history, offline view, example data.
6. Android, store listing, release.
