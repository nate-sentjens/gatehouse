#!/usr/bin/env bash
# README spec-traceability table, generated from features.json (the source of
# truth). Writes the table between the markers in README.md:
#   <!-- traceability:start -->  …  <!-- traceability:end -->
# Usage: scripts/traceability.sh           rewrite the table (then FORMAT_CMD)
#        scripts/traceability.sh --check   exit 1 if README.md is out of date
# check.sh runs --check, so the Stop hook blocks a turn that leaves it stale.
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT"
README=README.md
START='<!-- traceability:start -->'
END='<!-- traceability:end -->'
[[ -f features.json ]] || { echo "traceability: no features.json; nothing to do"; exit 0; }
if ! grep -qF "$START" "$README" 2>/dev/null || ! grep -qF "$END" "$README"; then
  echo "FAIL traceability: $README needs the markers $START and $END around the table" >&2
  exit 1
fi

# Feature | R-ids (consecutive runs collapsed) | contract tests | status
table() {
  jq -r '
    def ranges: map(ltrimstr("R") | tonumber) | unique
      | reduce .[] as $n ([]; if length > 0 and .[-1][1] == $n - 1
                              then .[-1][1] = $n else . + [[$n, $n]] end)
      | map(if .[0] == .[1] then "R\(.[0])" else "R\(.[0])–R\(.[1])" end) | join(", ");
    (if type == "array" then . else .features end) as $f
    | "| Feature | R-ids | Contract tests | Status |",
      "| --- | --- | --- | --- |",
      ($f[] | "| \(.id) \((.title // "") | split(":")[0]) | \(.spec_refs // [] | ranges) | \(.tests // [] | length) | "
        + (if .passes == true
           then "passing" + (if (.evidence.commit? // "") != "" then " (`\(.evidence.commit[0:7])`)" else "" end)
           else "not yet" end) + " |"),
      "",
      "Passing: \([$f[] | select(.passes == true)] | length) of \($f | length) features. Generated from",
      "`features.json` by `scripts/traceability.sh`; test names per feature are listed there."
  ' features.json
}

# Current block between the markers, normalised so table padding (prettier) doesn't matter.
norm() { sed -E 's/[[:space:]]+\|/ |/g; s/\|[[:space:]]+/| /g; s/-{3,}/---/g; s/[[:space:]]+$//' | grep -v '^$' || true; }
current() { awk -v s="$START" -v e="$END" '$0==e{f=0} f{print} $0==s{f=1}' "$README"; }

if [[ "${1:-}" == "--check" ]]; then
  if [[ "$(current | norm)" != "$(table | norm)" ]]; then
    echo "FAIL traceability: the README table is out of date with features.json. Run scripts/traceability.sh" >&2
    exit 1
  fi
  echo "ok   traceability"
  exit 0
fi

TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
table > "$TMP.table"
awk -v s="$START" -v e="$END" -v t="$TMP.table" '
  $0==s {print; print ""; while ((getline l < t) > 0) print l; print ""; skip=1; next}
  $0==e {skip=0}
  !skip {print}' "$README" > "$TMP"
cat "$TMP" > "$README"; rm -f "$TMP.table"
# shellcheck source=/dev/null
source .harness/commands.env 2>/dev/null || true
[[ -n "${FORMAT_CMD:-}" ]] && bash -c "$FORMAT_CMD $README" >/dev/null 2>&1 || true
echo "traceability: README.md table regenerated from features.json"
