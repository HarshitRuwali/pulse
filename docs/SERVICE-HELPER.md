# Service helper: design and protocol

Restarts named services on one machine for the Pulse app. The app's `services` extension speaks
this protocol; `helper/` implements it. Both sides are tested against the same examples.

## What it must never do

- Run a command that came over the network. A request names an entry of a list on the machine.
- Act on anything not on that list, or do anything but restart, report and list.
- Hold root in the process that listens on the network.
- Send or log the key.

## Parts

| Part | Runs as | Does |
|---|---|---|
| `pulse-helper serve` | system user `pulse-helper`, no privileges | Listens on the configured addresses, checks signatures, answers |
| `pulse-helper restarter` | root, unix socket only, no network | Checks the name against the list again, then runs one fixed command |

The restarter does not trust `serve`: a broken `serve` can restart listed services and nothing else.

The list is `/etc/pulse-helper/services`, owned by root, one entry a line, `#` for comments:

```text
nginx.service
docker:plex
docker:nextcloud critical
```

An entry is a full `*.service` unit name or `docker:<container name>`. No patterns. `critical`
makes the app ask for its name to be typed. `pulse-helper` cannot list itself. The file is read
again for every request. Commands, always as an argument list and never through a shell:
`systemctl restart -- <unit>`, `docker restart -- <container>`.

## Pairing

Each machine has its own random 32 byte key in `/etc/pulse-helper/key` (root:pulse-helper, 0640).
`pulse-helper pair` prints one line to paste into the app:

```text
pulse1|<machine name>|http://<address>:<port>|<key as 64 lowercase hex digits>
```

Machines must not share a key: after cloning one, delete the clone's key and make a new one.
The machine name should be the name Grafana uses. It has no `|` and no spaces.

## Requests

Plain http works: nothing in a request is secret, and it cannot be changed, replayed or made up
without the key. Service names are visible to someone who can read the traffic, so use it on a
tailnet or a trusted LAN.

```text
Pulse-Time: <unix seconds>
Pulse-Nonce: <32 lowercase hex digits, random, never reused>
Pulse-Signature: <hex HMAC-SHA256(key bytes, message)>

message = "pulse1\n" METHOD "\n" PATH "\n" TIME "\n" NONCE "\n" hex(SHA-256(body))
```

PATH is the request target exactly as sent, including any query. The body is UTF-8; no body is
the empty string. The helper refuses a time more than 60 seconds off, and a nonce it has seen in
the last 180 seconds. It checks the signature first, in constant time, so an unsigned request
learns nothing. Seen nonces age by the machine's uptime, and a request as old as a forgotten one is
refused, so setting the clock back does not make an old request new. A body over 4 KB is refused before it is read.

## Answers

Always JSON: `{"payload": "<JSON text>", "signature": "<hex>"}`, where

```text
signature = HMAC-SHA256(key, "pulse1-answer\n" NONCE "\n" STATUS "\n" hex(SHA-256(payload)))
```

STATUS is the HTTP status as decimal text and NONCE is the request's. The app drops an answer
whose signature is wrong. The one exception is a request with a bad signature: `401` with an
unsigned `{"payload":"{\"error\":\"signature\"}","signature":""}`, which the app reports as "the
key does not match". Anyone on the network could send that, so after a restart request the app
adds that the restart may have been started.

| Request | Payload on 200 |
|---|---|
| `GET /v1/services` | `{"machine": "...", "session": "<32 hex>", "services": [{"id": "docker:plex", "name": "plex", "kind": "docker", "state": "running", "since": 1767225600, "critical": false}]}` |
| `POST /v1/restart` with `{"id": "docker:plex", "session": "<32 hex>"}` | `{"job": "<32 hex>"}` |
| `GET /v1/jobs/<job>` | `{"state": "running"}`, `{"state": "succeeded"}` `{"state": "failed", "message": "..."}` or `{"state": "unknown", "message": "..."}` |

`session` is random and new each time the helper starts. A restart must repeat the one from the list
read just before it, so a captured restart is useless after the helper restarts, and on any other
machine even if it shares the key. `unknown` means the restart was started and its result was lost.

`kind` is `systemd` or `docker`. `state` is `running`, `stopped`, `failed`, `changing` or
`missing` or `unknown` (its state could not be read in time). `since` is unix seconds, or null.

Errors carry `{"error": "<code>", "message": "<for people>"}`: `400 bad-request`, `401 signature`,
`401 clock` (signed, with `"time": <helper's unix seconds>`), `401 replay`, `403 not-listed`,
`404 not-found`, `409 busy` (that service is already restarting), `409 stale` (wrong session), `429 slow-down`, `500 internal`.

Too many bad signatures from one address, or a request that is not well formed, get an unsigned `429`
or `400`. A restart succeeded only if the command exited 0 and the service is running 3 seconds later. A
service that starts and dies again is a failure, so a one-shot unit that exits when done always is:
do not list those. Jobs are kept for 10 minutes. Each restart is
written to the journal with the peer address, the entry and the result.
