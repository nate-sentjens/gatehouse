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
  echo "$(date '+%Y-%m-%dT%H:%M:%S') block tool=$TOOL target=$2" >> "$ROOT/.harness/hook.log"
  echo "BLOCKED by .claude/hooks/protect-paths.sh: $1" >&2
  exit 2
}

if [[ "$TOOL" == "Bash" ]]; then
  CMD="$(printf '%s' "$INPUT" | jq -r '.tool_input.command // ""')"
  case "$CMD" in
    *contract-lock*|*contract-unlock*)
      block "the contract lock is Nate's gate; Claude must not read, change, or run it. $UNLOCK_HINT" "$CMD" ;;
    *--no-verify*|*core.hooksPath*|*.config/harness*|*HARNESS_DENYLIST*)
      block "the privacy/secret git hooks and their private denylist are Nate's gate; Claude must not bypass or read them. Ask Nate." "(privacy-gate command)" ;;
    *.claude/hooks*|*.claude/settings*)
      block "harness hooks and settings are read-only for Claude. Ask Nate." "$CMD" ;;
  esac
  if [[ $LOCKED -eq 1 && "$CMD" == *tests/contract* ]]; then
    if grep -Eq '(>|\btee\b|sed[[:space:]]+-i|\brm\b|\bmv\b|\bcp\b|git[[:space:]]+(checkout|restore|stash|reset)|\bperl[[:space:]]+-pi|\btruncate\b|\bln\b)' <<<"$CMD"; then
      block "tests/contract is locked; this command looks like it writes there. Make the app pass the tests instead. $UNLOCK_HINT" "$CMD"
    fi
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
