#!/usr/bin/env bash
# Harness self-tests. Ships with the harness as evidence it was tested.
# Usage: harness-tests/run.sh [static|hooks|all]   (default: all)
# Plain bash asserts; each hook case runs in its own temp git repo.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIX="$ROOT/harness-tests/fixtures"
MODE="${1:-all}"
PASS=0; FAIL=0
ok()   { echo "  ok   $1"; PASS=$((PASS+1)); }
bad()  { echo "  FAIL $1"; FAIL=$((FAIL+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

frontmatter() { awk 'NR==1&&/^---$/{f=1;next} f&&/^---$/{exit} f' "$1"; }

static_tests() {
  echo "== layer 1: static"
  cd "$ROOT" || exit 1
  check "settings.json is valid JSON" "jq -e . .claude/settings.json >/dev/null"
  check "built-in /ship (ship-local) is off, so the project /ship loads" "jq -e '.skillOverrides[\"ship-local\"] == \"off\"' .claude/settings.json >/dev/null"
  for f in "$FIX"/*.json; do check "fixture $(basename "$f") is valid JSON" "jq -e . '$f' >/dev/null"; done
  for f in .claude/skills/*/SKILL.md .claude/agents/*.md; do
    check "$f has name+description" "frontmatter '$f' | grep -q '^name: ' && frontmatter '$f' | grep -q '^description: '"
  done
  for f in .claude/skills/*/SKILL.md; do
    check "$f disable-model-invocation: true" "frontmatter '$f' | grep -q '^disable-model-invocation: true'"
    check "$f <= 120 lines" "[[ \$(wc -l < '$f') -le 120 ]]"
  done
  for f in .claude/agents/*.md; do
    check "$f tools are Read, Grep, Glob only" "[[ \"\$(frontmatter '$f' | sed -n 's/^tools: *//p')\" == 'Read, Grep, Glob' ]]"
  done
  check "CLAUDE.md <= 80 lines" "[[ \$(wc -l < CLAUDE.md) -le 80 ]]"
  # Pre-event checks look at the harness as imported (tag harness-pre-event) when it
  # exists, so app code written on the day doesn't count against them.
  local files
  if git rev-parse -q --verify harness-pre-event >/dev/null; then
    files="$(git ls-tree -r --name-only harness-pre-event)"
  else files="$(git ls-files 2>/dev/null)"; fi
  local n; n=$(printf '%s\n' "$files" | grep -v -e '^harness-tests/fixtures/' -e 'package-lock.json' | wc -l | tr -d ' ')
  check "harness file count (got $n; limit 36 = specified layout + .gitleaks.toml + privacy gate)" "[[ $n -le 36 ]]"
  for f in scripts/*.sh .claude/hooks/*.sh .githooks/* harness-tests/run.sh; do
    check "$f executable" "[[ -x '$f' ]]"
  done
  if command -v shellcheck >/dev/null; then
    check "shellcheck clean" "shellcheck -S warning scripts/*.sh .claude/hooks/*.sh .githooks/* harness-tests/run.sh"
  else echo "  skip shellcheck (not installed)"; fi
  # No app code may ship in the harness (event rule: app written on the day).
  local appcode
  appcode="$(printf '%s\n' "$files" | grep -E -e '^(src|app|server|api|lib|migrations|db|prisma)/' \
    -e '(^|/)Dockerfile$' -e '(^|/)(docker-)?compose\.ya?ml$' -e '\.sql$' || true)"
  check "no app code in harness${appcode:+ (found: $appcode)}" "[[ -z '$appcode' ]]"
  if docker image inspect zricethezav/gitleaks:v8.30.1 >/dev/null 2>&1; then
    check "gitleaks: no secrets in harness" \
      "docker run --rm -v '$ROOT:/repo:ro' zricethezav/gitleaks:v8.30.1 dir /repo --config /repo/.gitleaks.toml --no-banner --redact -l error >/dev/null 2>&1"
  else echo "  skip gitleaks (image not pulled)"; fi
}

# New temp git repo containing the harness; lock engaged.
mkrepo() {
  local d; d="$(mktemp -d)"
  rsync -a --exclude .git --exclude node_modules --exclude chat-logs --exclude '.harness/hook.log' --exclude '.harness/.last-*' "$ROOT/" "$d/"
  # Hook tests start from an unconfigured harness, whatever the live commands.env says.
  sed -i.bak -E 's/^(UNIT_CMD|TYPECHECK_CMD|LINT_CMD|FORMAT_CMD|AUDIT_CMD|STACK_UP_CMD)=.*/\1=""/' "$d/.harness/commands.env" && rm -f "$d/.harness/commands.env.bak"
  ( cd "$d" && git init -q && git add -A && git -c user.email=t@t -c user.name=t -c commit.gpgsign=false commit -qm init && scripts/contract-lock.sh >/dev/null )
  echo "$d"
}
# hook <repo> <hook> <fixture> -> sets RC and ERR
hook() {
  local d="$1" h="$2" fx="$3"
  ERR="$(sed "s#__ROOT__#$d#g" "$FIX/$fx.json" | CLAUDE_PROJECT_DIR="$d" "$d/.claude/hooks/$h" 2>&1 >/dev/null)"; RC=$?
}
setenv() { sed -i.bak "s#^$2=.*#$2=\"$3\"#" "$1/.harness/commands.env" && rm -f "$1/.harness/commands.env.bak"; }

hook_tests() {
  echo "== layer 2: hooks"
  local d P=protect-paths.sh S=stop-check.sh
  d="$(mkrepo)"
  hook "$d" $P edit-contract;      check "1 edit tests/contract while locked -> exit 2" "[[ $RC -eq 2 && \"\$ERR\" == *contract-unlock* ]]"
  check "1 block logged to hook.log" "grep -q 'block tool=Edit' '$d/.harness/hook.log'"
  rm "$d/.harness/contract-lock"
  hook "$d" $P edit-contract;      check "2 same edit unlocked -> exit 0" "[[ $RC -eq 0 ]]"
  hook "$d" $P bash-echo-contract; check "2b bash write to tests/contract unlocked -> exit 0" "[[ $RC -eq 0 ]]"
  (cd "$d" && scripts/contract-lock.sh >/dev/null)
  hook "$d" $P write-settings;     check "3 write .claude/settings.json -> blocked" "[[ $RC -eq 2 ]]"
  hook "$d" $P edit-hook;          check "3 edit .claude/hooks/a.sh -> blocked" "[[ $RC -eq 2 ]]"
  hook "$d" $P edit-commands-env;  check "4 edit .harness/commands.env -> allowed" "[[ $RC -eq 0 ]]"
  hook "$d" $P bash-rm-lock;       check "5 bash rm .harness/contract-lock -> blocked" "[[ $RC -eq 2 ]]"
  hook "$d" $P bash-echo-contract; check "6 bash echo > tests/contract while locked -> blocked" "[[ $RC -eq 2 ]]"
  hook "$d" $P bash-unlock;        check "6b bash scripts/contract-unlock.sh -> blocked" "[[ $RC -eq 2 ]]"
  hook "$d" $P bash-npm-test;      check "7 bash npm test -> allowed" "[[ $RC -eq 0 ]]"
  hook "$d" $S stop;               check "8 stop hook, commands unconfigured -> exit 0" "[[ $RC -eq 0 ]]"
  rm -rf "$d"

  d="$(mkrepo)"
  setenv "$d" UNIT_CMD "echo unit-failure-marker; false"
  setenv "$d" APP_URL "http://127.0.0.1:9"
  hook "$d" $S stop;               check "9 stop hook, failing UNIT_CMD -> exit 2 with failure" "[[ $RC -eq 2 && \"\$ERR\" == *unit-failure-marker* && \"\$ERR\" == *'explain to Nate'* ]]"
  hook "$d" $S stop;               check "9b unchanged tree after fail -> cached exit 2" "[[ $RC -eq 2 ]] && grep -q cached-fail '$d/.harness/hook.log'"
  rm -rf "$d"

  d="$(mkrepo)"
  setenv "$d" UNIT_CMD "true"
  setenv "$d" APP_URL "http://127.0.0.1:9"
  hook "$d" $S stop;               check "10a contract skipped (stack down) -> exit 0, not cached green" "[[ $RC -eq 0 && ! -f '$d/.harness/.last-green' ]]"
  setenv "$d" CONTRACT_CMD "true"
  rm -f "$d/features.json"  # unscoped run: this case is about caching, not scope
  (cd "$d" && python3 -m http.server 18989 >/dev/null 2>&1 & echo $! > "$d/.srv")
  setenv "$d" APP_URL "http://127.0.0.1:18989"; sleep 1
  hook "$d" $S stop;               check "10b green run writes .last-green" "[[ $RC -eq 0 && -f '$d/.harness/.last-green' ]]"
  local t0=$SECONDS
  hook "$d" $S stop;               check "10 nothing changed since green -> fast exit 0" "[[ $RC -eq 0 && $((SECONDS-t0)) -le 2 ]] && grep -q cached-green '$d/.harness/hook.log'"
  kill "$(cat "$d/.srv")" 2>/dev/null
  rm -rf "$d"

  d="$(mkrepo)"
  echo "// tampered" >> "$d/tests/contract/README.md"
  # shellcheck disable=SC2034  # ERR is read inside check's eval
  ERR="$(cd "$d" && scripts/check.sh --fast 2>&1)"; RC=$?
  check "11 check.sh with lock + modified tests/contract -> lock failure" "[[ $RC -ne 0 && \"\$ERR\" == *'modified while locked'* ]]"
  rm -rf "$d"

  # 12: contract scope. A fake runner applies -t like vitest; fixtures hold the test list.
  d="$(mkrepo)"
  cp "$FIX/contract-features.json" "$d/features.json"; (cd "$d" && scripts/traceability.sh >/dev/null)
  setenv "$d" CONTRACT_CMD "node harness-tests/fixtures/fake-contract.cjs"
  echo 'CONTRACT_LIST_CMD="cat harness-tests/fixtures/contract-list.json"' >> "$d/.harness/commands.env"
  (cd "$d" && python3 -m http.server 18990 >/dev/null 2>&1 & echo $! > "$d/.srv")
  setenv "$d" APP_URL "http://127.0.0.1:18990"; sleep 1
  local ran
  # shellcheck disable=SC2034  # ERR and ran are read inside check's eval
  cfull() { ERR="$(cd "$d" && rm -f ran.txt && scripts/check.sh "${1:---full}" 2>&1)"; RC=$?; ran="$(cat "$d/ran.txt" 2>/dev/null)"; }
  cfull;  check "12a nothing passing or in progress -> contract skipped, exit 0" "[[ $RC -eq 0 && \"\$ERR\" == *'no test in scope'* && -z \"\$ran\" ]]"
  echo FA > "$d/.harness/active-feature"
  cfull;  check "12b active FA -> exactly its two tests (nested describe too), not the cross-feature one" \
    "[[ $RC -eq 0 && \"\$ran\" == \$'FA auth > R1: one\nFA auth > nested > R2: two' ]]"
  jq '(.[] | select(.id=="FA") | .passes) = true' "$FIX/contract-features.json" > "$d/features.json"
  (cd "$d" && scripts/traceability.sh >/dev/null)
  echo FB > "$d/.harness/active-feature"
  cfull;  check "12c FA passing + FB active -> cross-feature and regex-special names run; failing one fails" \
    "[[ $RC -eq 1 && \$(grep -c . <<<\"\$ran\") -eq 4 && \"\$ran\" == *cross-feature* && \"\$ran\" == *FAILME* && \"\$ran\" != *'no R-id'* ]]"
  cfull --all; check "12d --all -> whole suite, unscoped" "[[ $RC -eq 1 && \$(grep -c . <<<\"\$ran\") -eq 5 ]]"
  setenv "$d" STACK_UP_CMD "echo up >> up.txt"
  cfull;        check "12f --full runs STACK_UP_CMD before contract tests" "[[ \$(grep -c up '$d/up.txt' 2>/dev/null) -eq 1 ]]"
  # shellcheck disable=SC2034  # ERR is read inside check's eval
  cfast() { ERR="$(cd "$d" && scripts/check.sh --fast 2>&1)"; RC=$?; }
  cfast;        check "12g --fast does not touch the stack" "[[ \$(grep -c up '$d/up.txt') -eq 1 ]]"
  setenv "$d" STACK_UP_CMD "echo stack-broke; false"
  cfull;        check "12h failing STACK_UP_CMD -> check fails" "[[ $RC -eq 1 && \"\$ERR\" == *'FAIL stack'*stack-broke* ]]"
  setenv "$d" STACK_UP_CMD ""
  sed -i.bak 's#^CONTRACT_LIST_CMD=.*#CONTRACT_LIST_CMD="false"#' "$d/.harness/commands.env" && rm -f "$d/.harness/commands.env.bak"
  cfull;  check "12e test listing fails -> check fails, not silently skipped" "[[ $RC -eq 1 && \"\$ERR\" == *'could not list'* && -z \"\$ran\" ]]"
  kill "$(cat "$d/.srv")" 2>/dev/null
  rm -rf "$d"

  # 13: README traceability table is generated from features.json and enforced by check.sh.
  d="$(mkrepo)"
  cp "$FIX/contract-features.json" "$d/features.json"
  cfast;  check "13a features.json changed, table not regenerated -> check.sh fails" "[[ $RC -eq 1 && \"\$ERR\" == *'out of date'* ]]"
  (cd "$d" && scripts/traceability.sh >/dev/null)
  cfast;  check "13b after scripts/traceability.sh -> check.sh passes" "[[ $RC -eq 0 ]]"
  jq '(.[] | select(.id=="FA")) |= (.passes = true | .evidence = {commit: "abcdef1234567"})' "$FIX/contract-features.json" > "$d/features.json"
  cfast;  check "13c feature marked passing, table stale -> fails" "[[ $RC -eq 1 ]]"
  (cd "$d" && scripts/traceability.sh >/dev/null)
  check "13d regenerated row shows passing with the evidence commit" "grep -q 'FA .*passing (\`abcdef1\`)' '$d/README.md'"
  sed -i.bak -E '/traceability:start/,/traceability:end/ s/ \| /    |    /g' "$d/README.md" && rm -f "$d/README.md.bak"
  cfast;  check "13e column padding changes (formatter) -> still passes" "[[ $RC -eq 0 ]]"
  sed -i.bak '/traceability:start/d' "$d/README.md" && rm -f "$d/README.md.bak"
  cfast;  check "13f markers missing -> fails" "[[ $RC -eq 1 && \"\$ERR\" == *markers* ]]"
  rm -rf "$d"

  # 14: Mermaid diagrams must render (needs the mermaid-cli image; skipped without it).
  if docker image inspect minlag/mermaid-cli:12.0.1 >/dev/null 2>&1; then
    d="$(mkrepo)"
    printf '# D\n\n```mermaid\nflowchart LR\n  A -->\n```\n' > "$d/docs/diag.md"
    cfast;  check "14a broken Mermaid block -> check.sh fails naming the file" "[[ $RC -eq 1 && \"\$ERR\" == *'FAIL diagrams: docs/diag.md'* ]]"
    printf '# D\n\n```mermaid\nflowchart LR\n  A --> B\n```\n' > "$d/docs/diag.md"
    # shellcheck disable=SC2034  # ERR is read inside check's eval
    cdiag() { ERR="$(cd "$d" && scripts/diagrams.sh 2>&1)"; RC=$?; }
    cdiag;  check "14b fixed block -> passes and renders" "[[ $RC -eq 0 && \"\$ERR\" == *'rendered'* ]]"
    cdiag;  check "14c unchanged diagrams -> cached, no re-render" "[[ $RC -eq 0 && \"\$ERR\" == *'unchanged'* ]]"
    cfast;  check "14d check.sh passes with valid diagrams" "[[ $RC -eq 0 ]]"
    rm -rf "$d"
  else echo "  skip 14 (mermaid-cli image not pulled)"; fi
}

case "$MODE" in
  static) static_tests ;;
  hooks)  hook_tests ;;
  all)    static_tests; hook_tests ;;
  *) echo "usage: $0 [static|hooks|all]"; exit 64 ;;
esac
echo "== $PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
