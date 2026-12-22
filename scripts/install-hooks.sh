#!/usr/bin/env bash
# Points git at the repo's hooks: Conventional Commits and the hard-coded value check.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath .githooks
echo "hooks installed from .githooks"
