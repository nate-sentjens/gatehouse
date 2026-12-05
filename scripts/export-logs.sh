#!/usr/bin/env bash
# Copy this repo's Claude Code transcripts (main, subagent, worktree sessions)
# into chat-logs/ as raw .jsonl, preserving directory structure, and write an
# index. Idempotent: re-running refreshes copies and the index.
# Transcript location: ~/.claude/projects/<cwd with non-alphanumerics -> '-'>/
#   <session>.jsonl and <session>/subagents/agent-*.jsonl. Worktree sessions
#   live under the worktree path's own encoded dir (<repo>--claude-worktrees-*).
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
PROJECTS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"
ENC="$(printf '%s' "$ROOT" | sed 's/[^A-Za-z0-9]/-/g')"
OUT="$ROOT/chat-logs"
mkdir -p "$OUT"

found=0
for dir in "$PROJECTS/$ENC" "$PROJECTS/$ENC"--claude-worktrees-*; do
  [[ -d "$dir" ]] || continue
  name="$(basename "$dir")"
  label="main"
  [[ "$name" != "$ENC" ]] && label="worktree-${name#"$ENC"--claude-worktrees-}"
  mkdir -p "$OUT/$label"
  rsync -a --include='*/' --include='*.jsonl' --exclude='*' "$dir/" "$OUT/$label/"
  found=1
done
if [[ $found -eq 0 ]]; then
  echo "no transcripts found under $PROJECTS/$ENC*" >&2
  exit 1
fi

# Index
{
  echo "# Chat logs"
  echo
  echo "Raw Claude Code transcripts (.jsonl, unmodified) for this repo, exported by"
  echo "\`scripts/export-logs.sh\`. The JSONL format is internal to Claude Code."
  echo
  echo "| File | Kind | Session | Started | First user line |"
  echo "|---|---|---|---|---|"
  find "$OUT" -name '*.jsonl' | LC_ALL=C sort | while read -r f; do
    rel="${f#"$OUT"/}"
    kind="main"
    [[ "$rel" == */subagents/* ]] && kind="subagent"
    [[ "$rel" == worktree-* ]] && kind="worktree${kind/main/}"
    sid="$(jq -r 'select(.sessionId) | .sessionId' "$f" 2>/dev/null | head -n1)"
    ts="$(jq -r 'select(.timestamp) | .timestamp' "$f" 2>/dev/null | head -n1)"
    first="$(jq -r 'select(.type=="user" and (.message.content|type)=="string") | .message.content' "$f" 2>/dev/null \
      | grep -v '^<' | head -n1 | tr '\n|' '  ' | cut -c1-80)"
    echo "| \`$rel\` | $kind | ${sid:0:8} | $ts | $first |"
  done
} > "$OUT/README.md"
echo "exported $(find "$OUT" -name '*.jsonl' | wc -l | tr -d ' ') transcripts to chat-logs/ (index: chat-logs/README.md)"
echo "next: scripts/security.sh (scans chat-logs/ for secrets) before committing them"
