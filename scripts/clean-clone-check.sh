#!/usr/bin/env bash
# Prove "docker compose up and nothing else" works: fresh clone of HEAD into a
# temp dir, boot, run contract tests against it, tear down. Uses a separate
# compose project name so it doesn't touch your dev stack (stop the dev stack
# first if ports collide).
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
# shellcheck source=/dev/null
source .harness/commands.env
[[ -n "$(git status --porcelain)" ]] && echo "note: uncommitted changes are NOT included (clones HEAD)"
TMP="$(mktemp -d)"
PROJ="cleanclone$$"
cleanup() { (cd "$TMP/repo" 2>/dev/null && docker compose -p "$PROJ" down -v --remove-orphans >/dev/null 2>&1); rm -rf "$TMP"; }
trap cleanup EXIT

git clone -q "$ROOT" "$TMP/repo" || exit 1
cd "$TMP/repo" || exit 1
if [[ ! -f docker-compose.yml && ! -f compose.yaml && ! -f compose.yml && ! -f docker-compose.yaml ]]; then
  echo "FAIL: no compose file at repo root"; exit 1
fi
if ls .env .env.* >/dev/null 2>&1; then echo "FAIL: .env committed; compose must not need it"; exit 1; fi

echo "== docker compose up -d --build --wait (clean clone)"
if ! docker compose -p "$PROJ" up -d --build --wait; then
  echo "FAIL: stack did not become healthy"; docker compose -p "$PROJ" logs --tail 40; exit 1
fi
echo "== contract tests against $APP_URL"
(cd tests/contract && npm ci --prefer-offline --no-audit --no-fund >/dev/null 2>&1) || { echo "FAIL: npm ci in tests/contract"; exit 1; }
if (bash -c "APP_URL='$APP_URL' $CONTRACT_CMD"); then
  echo "PASS clean-clone: boots with docker compose up; contract tests green"
else
  echo "FAIL clean-clone: contract tests failed against the clean clone"
  docker compose -p "$PROJ" logs --tail 40 app 2>/dev/null
  exit 1
fi
