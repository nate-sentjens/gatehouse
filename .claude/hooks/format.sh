#!/usr/bin/env bash
# PostToolUse hook: runs FORMAT_CMD on the edited file. Never blocks.
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$ROOT" || exit 0
# shellcheck source=/dev/null
source .harness/commands.env 2>/dev/null || exit 0
[[ -z "${FORMAT_CMD:-}" ]] && exit 0
FILE="$(jq -r '.tool_input.file_path // ""' 2>/dev/null)"
[[ -z "$FILE" || ! -f "$FILE" ]] && exit 0
bash -c "$FORMAT_CMD \"\$1\"" _ "$FILE" >/dev/null 2>&1 || true
exit 0
