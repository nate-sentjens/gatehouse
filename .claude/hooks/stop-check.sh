#!/usr/bin/env bash
# Stop hook: the definition of done. Runs scripts/check.sh --full when the
# working tree changed since the last green run. Exit 2 = Claude keeps working.
# Loop protection: Claude Code's built-in cap on consecutive Stop blocks
# (see HARNESS.md); we also never re-run a slow check on an unchanged tree.
set -uo pipefail
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$ROOT" || exit 0
INPUT="$(cat || true)"
ACTIVE="$(printf '%s' "$INPUT" | jq -r '.stop_hook_active // false' 2>/dev/null || echo false)"
LOG=.harness/hook.log
START=$(date +%s)
log() { echo "$(date '+%Y-%m-%dT%H:%M:%S') stop $1 active=$ACTIVE $(( $(date +%s) - START ))s" >> "$LOG"; }

# shellcheck source=/dev/null
source .harness/commands.env 2>/dev/null || exit 0
if [[ -z "${UNIT_CMD:-}${TYPECHECK_CMD:-}${LINT_CMD:-}" ]]; then
  log "skip-unconfigured"; exit 0
fi

tree_hash() {
  { git diff HEAD 2>/dev/null
    git ls-files -o --exclude-standard -z | xargs -0 shasum 2>/dev/null
  } | shasum | cut -d' ' -f1
}
HASH="$(tree_hash)"
if [[ -f .harness/.last-green && "$HASH" == "$(cat .harness/.last-green)" ]]; then
  log "cached-green"; exit 0
fi
if [[ -f .harness/.last-fail && "$HASH" == "$(head -n1 .harness/.last-fail)" ]]; then
  log "cached-fail"
  { tail -n +2 .harness/.last-fail
    echo "Nothing changed since this failure. Fix these before finishing, or explain to Nate why you can't."; } >&2
  exit 2
fi

OUT="$(scripts/check.sh --full 2>&1)"; CODE=$?
case $CODE in
  0) echo "$HASH" > .harness/.last-green; rm -f .harness/.last-fail; log "pass"; exit 0 ;;
  3) rm -f .harness/.last-fail; log "pass-contract-skipped"; exit 0 ;;
  *) TRIM="$(echo "$OUT" | tail -n 60)"
     printf '%s\n%s\n' "$HASH" "$TRIM" > .harness/.last-fail
     log "fail"
     { echo "scripts/check.sh --full failed:"; echo "$TRIM"
       echo "Fix these before finishing, or explain to Nate why you can't."; } >&2
     exit 2 ;;
esac
