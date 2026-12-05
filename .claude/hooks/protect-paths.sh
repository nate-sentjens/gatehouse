#!/usr/bin/env bash
# PreToolUse hook: protects the harness and the locked contract tests.
# Edit/Write/MultiEdit/NotebookEdit: deterministic path check.
# Bash: HEURISTIC string match only; scripts/check.sh's lock hash is the backstop.
set -uo pipefail
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
INPUT="$(cat)"
TOOL="$(printf '%s' "$INPUT" | jq -r '.tool_name // ""')"
LOCKED=0; [[ -f "$ROOT/.harness/contract-lock" ]] && LOCKED=1
UNLOCK_HINT="If this change is really needed, ask Nate to run \`! scripts/contract-unlock.sh\`."

block() {
  mkdir -p "$ROOT/.harness"
  local target; target="$(head -n1 <<<"$2" | cut -c1-160)"
  echo "$(date '+%Y-%m-%dT%H:%M:%S') block tool=$TOOL target=$target" >> "$ROOT/.harness/hook.log"
  echo "BLOCKED by .claude/hooks/protect-paths.sh: $1" >&2
  exit 2
}

# Write operations a Bash command can perform on a path (heuristic).
OPS='\btee\b|\bsed[[:space:]]+(-[a-zA-Z]*[[:space:]]+)*-i|\brm\b|\bmv\b|\bcp\b|\bln\b|\btruncate\b|\btouch\b|\bchmod\b|\bperl[[:space:]]+-[a-z]*i|\bgit[[:space:]]+(checkout|restore|stash|reset|rm|mv|clean)\b'
# writes_to <path-regex>: true if the command looks like it writes to that path,
# either directly (redirect/tee/op with the path as argument) or after cd-ing into it.
writes_to() {
  local p="$1" clean
  # Drop fd duplications (2>&1) and redirects to /dev/null: they write nothing.
  clean="$(sed -E 's/[0-9]*>&[0-9-]+//g; s#[0-9]*>>?[[:space:]]*/dev/null##g' <<<"$CMD")"
  grep -Eq "(>>?|\\btee\\b([[:space:]]+-a)?)[[:space:]]*['\"]?(\\./)?$p" <<<"$clean" && return 0
  grep -Eq "($OPS)[^;&|]*$p" <<<"$clean" && return 0
  # cd only counts in command position (start, or after ; & | ( ), not inside quoted text.
  if grep -Eq "(^|[;&|(])[[:space:]]*cd[[:space:]]+['\"]?(\\./)?$p" <<<"$clean"; then
    grep -Eq "(>|$OPS)" <<<"$clean" && return 0
  fi
  return 1
}

if [[ "$TOOL" == "Bash" ]]; then
  CMD="$(printf '%s' "$INPUT" | jq -r '.tool_input.command // ""')"
  case "$CMD" in
    *contract-lock.sh*|*contract-unlock.sh*)
      block "the contract lock scripts are Nate's gate; Claude must not run them. $UNLOCK_HINT" "$CMD" ;;
    *--no-verify*|*core.hooksPath*|*.config/harness*|*HARNESS_DENYLIST*)
      block "the privacy/secret git hooks and their private denylist are Nate's gate; Claude must not bypass or read them. Ask Nate." "(privacy-gate command)" ;;
  esac
  writes_to '\.harness/contract-lock' && block "the contract lock is Nate's gate. $UNLOCK_HINT" "$CMD"
  writes_to '\.claude/(hooks|settings)' && block "harness hooks and settings are read-only for Claude. Ask Nate." "$CMD"
  writes_to '(\.githooks|scripts/(privacy-scan|claude|export-logs)\.sh)' && block "the privacy gate is read-only for Claude. Ask Nate." "$CMD"
  if [[ $LOCKED -eq 1 ]] && writes_to 'tests/contract'; then
    block "tests/contract is locked; this command looks like it writes there. Make the app pass the tests instead. $UNLOCK_HINT" "$CMD"
  fi
  exit 0
fi

FILE="$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path // .tool_input.notebook_path // ""')"
[[ -z "$FILE" ]] && exit 0
REL="${FILE#"$ROOT"/}"
REL="${REL#./}"

case "$REL" in
  .harness/commands.env) exit 0 ;;
  .claude/settings*.json) block "$REL is harness config; Claude may not edit it. Ask Nate." "$REL" ;;
  .claude/hooks/*) block "$REL is a harness hook; Claude may not edit it. Ask Nate." "$REL" ;;
  .githooks/*|scripts/privacy-scan.sh|scripts/claude.sh|scripts/export-logs.sh) block "$REL is part of the privacy gate; Claude may not edit it. Ask Nate." "$REL" ;;
  .harness/contract-lock) block "the contract lock is Nate's gate. $UNLOCK_HINT" "$REL" ;;
  tests/contract/*)
    if [[ $LOCKED -eq 1 ]]; then
      block "tests/contract is locked. Make the app pass the tests instead of changing them. $UNLOCK_HINT" "$REL"
    fi ;;
esac
exit 0
