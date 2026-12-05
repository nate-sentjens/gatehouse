#!/usr/bin/env bash
# Usage: scripts/check.sh --fast|--full|--all
#   --fast  README traceability table in sync with features.json, Mermaid diagrams
#           render, typecheck, lint, unit
#   --full  --fast + the contract tests IN SCOPE: tests whose R-ids all belong to
#           features that pass (features.json) or to the feature in progress
#           (.harness/active-feature, written by /slice). The Stop hook runs this.
#   --all   --fast + the whole contract suite (the real score; /ship uses it).
#   --full and --all first run STACK_UP_CMD (rebuild + restart the stack).
# Exit: 0 = all ran and passed (or no contract test in scope yet), 1 = failure,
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

# README traceability table must match features.json (scripts/traceability.sh).
[[ -x scripts/traceability.sh ]] && run_step traceability "scripts/traceability.sh --check"
# Mermaid diagrams in *.md must render (cached; re-renders only changed diagrams).
[[ -x scripts/diagrams.sh ]] && run_step diagrams "scripts/diagrams.sh"
run_step typecheck "${TYPECHECK_CMD:-}"
run_step lint "${LINT_CMD:-}"
run_step unit "${UNIT_CMD:-}"

# contract_scope: sets SCOPE_DESC and exports CONTRACT_PATTERN, a vitest -t regex
# matching exactly the in-scope tests (vitest joins describe and test names
# with a space). Empty pattern = nothing in scope. A test is in scope only if
# EVERY R-id in its name is in scope, so cross-feature tests wait for both.
contract_scope() {
  local active="" rids
  [[ -f .harness/active-feature ]] && active="$(tr -d '[:space:]' < .harness/active-feature)"
  rids="$(jq -r --arg a "$active" '(if type=="array" then . else .features end)
      | map(select(.passes==true or .id==$a)) | [.[].spec_refs[]?] | unique | join(" ")' features.json)"
  SCOPE_DESC="passing: $(jq -r '(if type=="array" then . else .features end)
      | map(select(.passes==true) | .id) | join(",") | if .=="" then "none" else . end' features.json); in progress: ${active:-none}"
  export CONTRACT_PATTERN=""
  [[ -z "$rids" ]] && return 0
  local list out errf listcmd="${CONTRACT_LIST_CMD:-cd tests/contract && npx vitest list --json}"
  errf="$(mktemp)"
  # A listing failure (e.g. a test file that doesn't compile) must fail, not empty the scope.
  if ! list="$(bash -c "$listcmd" 2>"$errf")" \
     || ! out="$(jq -r --arg r "$rids" '($r | split(" ")) as $ok
      | [ .[].name
          | select([scan("\\bR[0-9]+\\b")] as $ids | ($ids | length) > 0 and ($ids | all(. as $x | $ok | index($x))))
          | gsub("(?<c>[.*+?^${}()|\\[\\]\\\\])"; "\\\(.c)")
          | gsub(" > "; "(?: > | )") ]
      | "\(length)", (if length == 0 then "" else "^(?:" + join("|") + ")$" end)' <<<"$list" 2>>"$errf")"; then
    echo "FAIL contract: could not list contract tests ($listcmd)"
    { cat "$errf"; echo "$list"; } | tail -n "$MAX_LINES"
    rm -f "$errf"; FAILED=1; return 1
  fi
  rm -f "$errf"
  CONTRACT_PATTERN="$(sed -n '2p' <<<"$out")"
  SCOPE_DESC="$SCOPE_DESC; $(sed -n '1p' <<<"$out") tests"
  return 0
}

SKIPPED_CONTRACT=0
# Rebuild/restart the stack first so contract tests hit the current code, not a
# stale image (the app container doesn't reload). Skipped in `claude -w` worktrees:
# their compose project would clash with the main checkout's ports.
if [[ ( "$MODE" == "--full" || "$MODE" == "--all" ) && -n "${STACK_UP_CMD:-}" ]]; then
  if [[ "$(git rev-parse --git-dir 2>/dev/null)" != "$(git rev-parse --git-common-dir 2>/dev/null)" ]]; then
    echo "skip stack rebuild: in a worktree; contract tests hit the main checkout's stack (not this code)"
  else
    run_step stack "$STACK_UP_CMD"
  fi
fi
if [[ "$MODE" == "--full" || "$MODE" == "--all" ]]; then
  if curl -fsS -m 3 -o /dev/null "${APP_URL}${HEALTH_PATH:-/health}" 2>/dev/null \
     || curl -sS -m 3 -o /dev/null "${APP_URL}" 2>/dev/null; then
    if [[ "$MODE" == "--all" || ! -f features.json ]]; then
      run_step contract "APP_URL='$APP_URL' ${CONTRACT_CMD:-}"
    else
      if ! contract_scope; then
        :  # listing failure already reported
      elif [[ -z "$CONTRACT_PATTERN" ]]; then
        echo "skip contract: no test in scope ($SCOPE_DESC). check.sh --all runs the whole suite."
      else
        echo "contract scope: $SCOPE_DESC"
        run_step contract "APP_URL='$APP_URL' ${CONTRACT_CMD:-} -t \"\$CONTRACT_PATTERN\""
      fi
    fi
  else
    echo "stack not reachable: contract tests skipped (${APP_URL}; start it with docker compose up)"
    SKIPPED_CONTRACT=1
  fi
fi

if [[ $FAILED -ne 0 ]]; then exit 1; fi
if [[ $SKIPPED_CONTRACT -ne 0 ]]; then exit 3; fi
exit 0
