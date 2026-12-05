#!/usr/bin/env bash
# Mermaid diagrams in Markdown: render every ```mermaid block with the official
# mermaid-cli (Docker) so a syntax error fails here, not as an error box on GitHub.
# check.sh runs this; it re-renders only when some diagram changed since the
# last success (hash in .harness/.diagrams-ok), so unchanged runs are instant.
# Usage: scripts/diagrams.sh            check (exit 1 names file and error)
#        scripts/diagrams.sh --force    re-render even if unchanged
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT" || exit 1
IMAGE="${MERMAID_IMAGE:-minlag/mermaid-cli:12.0.1}"
CACHE=.harness/.diagrams-ok

FILES=()
while IFS= read -r f; do
  [[ -f "$f" ]] && grep -q '^```mermaid' "$f" && FILES+=("$f")
done < <(git ls-files -co --exclude-standard -- '*.md' ':!:chat-logs/**' ':!:**/node_modules/**' | LC_ALL=C sort)
if [[ ${#FILES[@]} -eq 0 ]]; then echo "ok   diagrams (none)"; exit 0; fi

# Hash of the diagram blocks only (with their file names), so prose edits don't re-render.
HASH="$(for f in "${FILES[@]}"; do echo "== $f"; awk '/^```mermaid/{m=1} m{print} m&&/^```$/{m=0}' "$f"; done | shasum | cut -d' ' -f1)"
if [[ "${1:-}" != "--force" && -f "$CACHE" && "$(cat "$CACHE")" == "$HASH" ]]; then
  echo "ok   diagrams (${#FILES[@]} files, unchanged)"; exit 0
fi
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "skip diagrams: $IMAGE not pulled (docker pull $IMAGE)"; exit 0
fi

OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
FAILED=0
for f in "${FILES[@]}"; do
  if ! err="$(docker run --rm -u "$(id -u):$(id -g)" -v "$ROOT:/data:ro" -v "$OUT:/out" \
       "$IMAGE" -q -i "/data/$f" -o "/out/$(echo "$f" | tr '/' '_')" 2>&1)"; then
    echo "FAIL diagrams: $f"
    grep -v '^[[:space:]]*at ' <<<"$err" | grep -v '^$' | head -n 8
    FAILED=1
  fi
done
if [[ $FAILED -ne 0 ]]; then
  echo "Fix the Mermaid syntax above (mermaid.js.org/syntax). GitHub would show these as errors."
  exit 1
fi
echo "$HASH" > "$CACHE"
echo "ok   diagrams (${#FILES[@]} files rendered)"
