#!/usr/bin/env bash
# Copy this repo's Claude Code transcripts (main, subagent, worktree sessions)
# into chat-logs/ as raw .jsonl, preserving directory structure, and write an
# index. Idempotent: re-running refreshes copies and the index.
# One exception to "raw": Claude Code writes the logged-in account's email
# (and org name) into every session's context. Those exact strings, read from
# the local profile at export time, are replaced with [redacted-account-email]
# / [redacted-account-org]. The local OS username (in home paths such as
# /Users/<name>/... and their encoded forms) is replaced with "agent".
# Nothing else is changed.
# Transcript location: ~/.claude/projects/<cwd with non-alphanumerics -> '-'>/
#   <session>.jsonl and <session>/subagents/agent-*.jsonl. Worktree sessions
#   live under the worktree path's own encoded dir (<repo>--claude-worktrees-*).
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
# Event sessions run via scripts/claude.sh with CLAUDE_CONFIG_DIR=~/.claude-event.
CONFIG_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude-event}"
[[ -d "$CONFIG_DIR" ]] || CONFIG_DIR="$HOME/.claude"
PROJECTS="$CONFIG_DIR/projects"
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

# Redact the account owner's email, org name and OS username (see header).
ACCT_JSON="$CONFIG_DIR/.claude.json"; [[ -f "$ACCT_JSON" ]] || ACCT_JSON="$HOME/.claude.json"
ACCT_EMAIL="$(jq -r '.oauthAccount.emailAddress // empty' "$ACCT_JSON" 2>/dev/null)"
ACCT_ORG="$(jq -r '.oauthAccount.organizationName // empty' "$ACCT_JSON" 2>/dev/null)"
LOCAL_USER="$(id -un)"
find "$OUT" -name '*.jsonl' -print0 | while IFS= read -r -d '' f; do
  E="$ACCT_EMAIL" O="$ACCT_ORG" U="$LOCAL_USER" perl -pi -e '
    s/\Q$ENV{E}\E/[redacted-account-email]/gi if length $ENV{E};
    s/\Q$ENV{O}\E/[redacted-account-org]/g if length($ENV{O}) > 3;
    s/\Q$ENV{U}\E/agent/gi if length($ENV{U}) > 3;' "$f"
done

# Index
{
  echo "# Chat logs"
  echo
  echo "Raw Claude Code transcripts (.jsonl) for this repo, exported by"
  echo "\`scripts/export-logs.sh\`. The JSONL format is internal to Claude Code."
  echo "Unmodified except that the logged-in account's email and org name are"
  echo "replaced with \`[redacted-account-email]\` / \`[redacted-account-org]\`, and"
  echo "the local OS username in home paths is replaced with \`agent\` (/Users/agent/...)."
  echo
  echo "| File | Kind | Session | Started | First user line |"
  echo "|---|---|---|---|---|"
  find "$OUT" -name '*.jsonl' | LC_ALL=C sort | while read -r f; do
    rel="${f#"$OUT"/}"
    kind="main"
    [[ "$rel" == */subagents/* ]] && kind="subagent"
    [[ "$rel" == worktree-* ]] && kind="worktree${kind/main/}"
    sid="$(jq -r 'select(.sessionId) | .sessionId' "$f" 2>/dev/null | head -n1 || true)"
    ts="$(jq -r 'select(.timestamp) | .timestamp' "$f" 2>/dev/null | head -n1 || true)"
    # First thing the user typed: a skill invocation renders as "/name args";
    # otherwise the first line that isn't a system tag. Never fails the export.
    first="$(jq -rn '[inputs
        | select(.type=="user" and (.isMeta|not))
        | .message.content
        | if type=="string" then . elif type=="array" then (map(select(.type=="text")|.text)|join("\n")) else "" end
        | select(length>0)
        | if test("<command-name>") then
            ((capture("<command-name>(?<n>[^<]*)</command-name>")? // {n:""}).n) + " "
            + ((capture("<command-args>(?<a>[^<]*)</command-args>")? // {a:""}).a)
          else (split("\n") | map(select((test("^\\s*<")|not) and length>0)) | .[0] // empty) end
        | select(length>0)] | .[0] // ""' "$f" 2>/dev/null | head -n1 | tr '\n|' '  ' | cut -c1-80 || true)"
    echo "| \`$rel\` | $kind | ${sid:0:8} | $ts | $first |"
  done
} > "$OUT/README.md"
echo "exported $(find "$OUT" -name '*.jsonl' | wc -l | tr -d ' ') transcripts to chat-logs/ (index: chat-logs/README.md)"
echo "next: scripts/security.sh (scans chat-logs/ for secrets) before committing them"
