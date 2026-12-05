#!/usr/bin/env bash
# Human gate. Nate runs this in Claude Code as: ! scripts/contract-lock.sh
# Stores the hash of tests/contract (minus node_modules) in .harness/contract-lock.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
hash="$(find tests/contract -path '*/node_modules' -prune -o -type f -print \
  | LC_ALL=C sort | xargs shasum | shasum | cut -d' ' -f1)"
echo "$hash" > .harness/contract-lock
echo "contract tests LOCKED ($hash). Commit it: git add .harness/contract-lock tests/contract && git commit -m 'test: lock contract tests'"
