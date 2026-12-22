# Pulse: product requirements

Working name. Status: v1 in progress.

## Problem

Grafana's web UI is hard to use on a phone. Panels are built for a wide screen, variable
pickers and time ranges are fiddly with a thumb, and checking "is everything fine?" takes
several pinches and reloads. The homelab already sends every metric, log and alert to one
Grafana, so the data exists. What is missing is a phone-first way to read it, and later,
to act on it.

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
- Push notifications. Alerts already reach the phone through the existing chat relay.
- Android, iPad layouts, widgets, App Store release.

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
| Alerts | `/api/prometheus/grafana/api/v1/alerts` |
| Dashboards | `/api/search?type=dash-db`, `/api/dashboards/uid/<uid>` |

Hosts are the values of one Prometheus label (`host` by default, configurable, e.g.
`instance`) on `node_uname_info` over the last 6 h. A host is up while it still reports that
metric and its `up` series are not all 0, so one failed side exporter does not mark it down.
The app remembers every host it has seen, per server and host label, so a host that has been
silent for longer than 6 h stays on the Fleet screen as "Not reporting" until it is forgotten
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

## v2: controls (not started)

Reboot, stop or start a VM or container, and restart a named service. Grafana cannot do
this, so v2 adds a small control API on the private network:

- A fixed allow-list of actions, each one a Proxmox API call or a named systemd unit, with
  no free-form commands.
- Its own token, separate from the Grafana token, held in the Keychain behind Face ID.
- A confirmation step in the app for every action, and an audit log of who did what when,
  shipped to Loki so it shows up in the app.
- Reachable only on the private network, never through a public tunnel.
- The hypervisor itself is never rebootable from the phone.

v2 needs its own design review before any code.

## Milestones

1. Core API client and decoding, with tests on recorded fixtures.
2. Fleet, Host, Alerts screens.
3. Dashboards with native panels and variables. Logs.
4. Build on a Mac, run the tests on a simulator, install on the phone.
5. v2 design review.
