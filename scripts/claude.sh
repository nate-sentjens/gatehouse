#!/usr/bin/env bash
# Start Claude Code for this repo in an isolated profile, so nothing from the
# author's other work (user-level CLAUDE.md and rules, user skills, MCP servers,
# plugins, hooks) enters the session, and therefore nothing from it can reach
# chat-logs/ in this public repo. Project settings, hooks, skills and agents
# load normally. Extra arguments pass through (e.g. -w <name>, --resume).
#
# Verified on Claude Code 2.1.337: CLAUDE_CONFIG_DIR alone still loaded the
# user CLAUDE.md, user skills and MCP servers. These flags are all required.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
export CLAUDE_CONFIG_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude-event}"
exec claude \
  --setting-sources project,local \
  --strict-mcp-config --mcp-config '{"mcpServers":{}}' \
  --settings "{\"claudeMdExcludes\":[\"$HOME/.claude/CLAUDE.md\",\"$HOME/.claude/rules/**\"]}" \
  "$@"
