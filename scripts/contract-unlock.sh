#!/usr/bin/env bash
# Human gate. Nate runs this in Claude Code as: ! scripts/contract-unlock.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
rm -f .harness/contract-lock
echo "contract tests UNLOCKED. Claude may now edit tests/contract/."
echo "REMINDER: re-lock when the tests are written: ! scripts/contract-lock.sh"
