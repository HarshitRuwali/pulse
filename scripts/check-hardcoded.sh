#!/usr/bin/env bash
# Fails when a tracked (or staged) file contains something that must never be
# hard-coded: a real IPv4 address, a tailnet or LAN name, a Grafana token, an
# email address, or an Apple team ID outside the example config.
#
#   scripts/check-hardcoded.sh            # every tracked file
#   scripts/check-hardcoded.sh --staged   # only what is about to be committed
#
# Allowed: documentation ranges 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24,
# loopback, 0.0.0.0, 100.64.0.0 (the start of the shared range Tailscale uses, not
# a host), and example.com/.org/.net names. Lock files are skipped: package@version
# reads like an email address.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# Files worth the close look below, found in one pass, because that look starts several
# processes per file. This must match everything the checks below match; more is harmless.
maybe='([0-9]{1,3}\.){3}[0-9]{1,3}|\.(ts\.net|lan|home\.arpa|internal)|glsa_|eyJrIjoi|Bearer |@[A-Za-z0-9.-]+\.[A-Za-z]{2}|DEVELOPMENT_TEAM'
# Exit code 1 only means that nothing matched. Names are not quoted, so that they can be opened.
candidates() { LC_ALL=C git -c core.quotePath=false grep -alE "$@" -e "$maybe" || [[ $? -eq 1 ]]; }

# A while-read loop, not mapfile, and no arrays: macOS ships bash 3.2, which
# has no mapfile and treats an empty array as unbound under set -u.
list_files() {
  if [[ "${1:-}" == "--staged" ]]; then
    git -c core.quotePath=false diff --cached --name-only --diff-filter=ACMR | grep -Fxf <(candidates --cached) || true
  else
    candidates
  fi
}

status=0
report() { echo "hard-coded value: $1"; status=1; }

while IFS= read -r f; do
  [[ -n "$f" ]] || continue
  [[ -f "$f" ]] || continue
  case "$f" in
    scripts/check-hardcoded.sh|Config/Local.example.xcconfig|app/Config/Local.example.xcconfig) continue ;;
    *.png|*.jpg|*.pdf|*.otf|*.ttf|*.jar|*.keystore|*/bun.lock) continue ;;
  esac
  if [[ "${1:-}" == "--staged" ]]; then content=$(git show ":$f"); else content=$(cat "$f"); fi

  # IPv4 addresses, except documentation ranges, loopback and 0.0.0.0.
  while IFS= read -r ip; do
    [[ -z "$ip" ]] && continue
    case "$ip" in
      192.0.2.*|198.51.100.*|203.0.113.*|127.0.0.1|0.0.0.0|100.64.0.0) ;;
      *) # skip version-like strings such as 1.2.3.4 in build settings only if all octets < 10
         if [[ "$ip" =~ ^[0-9]\.[0-9]\.[0-9]\.[0-9]$ ]]; then continue; fi
         report "$f: IPv4 address $ip" ;;
    esac
  done < <(grep -oE '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' <<<"$content" || true)

  grep -nE '\.ts\.net\b|\.lan\b|\.home\.arpa\b|\.internal\b' <<<"$content" | sed "s|^|$f: tailnet or LAN name: |" | grep . && status=1 || true
  grep -nE 'glsa_[A-Za-z0-9_]{8,}|eyJrIjoi[A-Za-z0-9+/=]{8,}' <<<"$content" | sed "s|^|$f: Grafana token: |" | grep . && status=1 || true
  grep -nE 'Bearer [A-Za-z0-9._-]{16,}' <<<"$content" | sed "s|^|$f: literal bearer token: |" | grep . && status=1 || true
  grep -noE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' <<<"$content" \
    | grep -vE '@(example\.(com|org|net)|users\.noreply\.github\.com)$' \
    | sed "s|^|$f: email address: |" | grep . && status=1 || true
  grep -nE 'DEVELOPMENT_TEAM *= *[A-Z0-9]{10}\b' <<<"$content" | sed "s|^|$f: Apple team ID: |" | grep . && status=1 || true
done < <(list_files "${1:-}")

if [[ $status -ne 0 ]]; then
  echo "Move the value into Settings, Config/Local.xcconfig or a test fixture with example names."
fi
exit $status
