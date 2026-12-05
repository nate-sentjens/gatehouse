#!/usr/bin/env bash
# Usage: scripts/check.sh --fast|--full
# Exit: 0 = all ran and passed, 1 = failure,
#       3 = passed but contract tests skipped (stack not reachable).
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT" || exit 1
MODE="${1:---fast}"
# shellcheck source=/dev/null
source .harness/commands.env
MAX_LINES=40
FAILED=0

contract_hash() {
  find tests/contract -path '*/node_modules' -prune -o -type f -print 2>/dev/null \
    | LC_ALL=C sort | xargs shasum 2>/dev/null | shasum | cut -d' ' -f1
}

# Deterministic backstop for the contract lock.
if [[ -f .harness/contract-lock ]]; then
  if [[ "$(contract_hash)" != "$(tr -d '[:space:]' < .harness/contract-lock)" ]]; then
    echo "FAIL lock: contract tests modified while locked (tests/contract hash differs from .harness/contract-lock)."
    echo "     Revert the change (git checkout -- tests/contract) or ask Nate to run: ! scripts/contract-unlock.sh"
    exit 1
  fi
fi

run_step() {
  local name="$1" cmd="$2" out
  if [[ -z "$cmd" ]]; then echo "skip $name: not set in .harness/commands.env"; return 0; fi
  if out="$(bash -c "$cmd" 2>&1)"; then
    echo "ok   $name"
  else
    echo "FAIL $name: $cmd"
    echo "$out" | tail -n "$MAX_LINES"
    FAILED=1
  fi
}

run_step typecheck "${TYPECHECK_CMD:-}"
run_step lint "${LINT_CMD:-}"
run_step unit "${UNIT_CMD:-}"

SKIPPED_CONTRACT=0
if [[ "$MODE" == "--full" ]]; then
  if curl -fsS -m 3 -o /dev/null "${APP_URL}${HEALTH_PATH:-/health}" 2>/dev/null \
     || curl -sS -m 3 -o /dev/null "${APP_URL}" 2>/dev/null; then
    run_step contract "APP_URL='$APP_URL' ${CONTRACT_CMD:-}"
  else
    echo "stack not reachable: contract tests skipped (${APP_URL}; start it with docker compose up)"
    SKIPPED_CONTRACT=1
  fi
fi

if [[ $FAILED -ne 0 ]]; then exit 1; fi
if [[ $SKIPPED_CONTRACT -ne 0 ]]; then exit 3; fi
exit 0
