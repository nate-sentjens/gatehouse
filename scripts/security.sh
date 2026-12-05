#!/usr/bin/env bash
# Security scan: gitleaks (Docker) over the working tree incl. chat-logs/,
# the privacy scan (private denylist, noreply identities),
# then AUDIT_CMD if set, then semgrep only if its image is already pulled
# (no network needed at the venue). Exit non-zero on any finding.
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
# shellcheck source=/dev/null
source .harness/commands.env
GITLEAKS="zricethezav/gitleaks:v8.30.1"
SEMGREP="semgrep/semgrep:1.188.0"
FAILED=0

echo "== gitleaks (working tree incl. chat-logs/)"
if out="$(docker run --rm -v "$ROOT:/repo:ro" "$GITLEAKS" dir /repo --config /repo/.gitleaks.toml --no-banner --redact -l warn 2>&1)"; then
  echo "ok   gitleaks: no leaks"
else
  echo "$out" | tail -n 40; echo "FAIL gitleaks: possible secrets (scrub before pushing)"; FAILED=1
fi

echo "== privacy: private denylist + noreply identities (tree incl. chat-logs/, all history)"
if [[ -x scripts/privacy-scan.sh ]]; then
  scripts/privacy-scan.sh --tree || FAILED=1
  scripts/privacy-scan.sh --history || FAILED=1
else echo "skip privacy-scan: not installed"; fi

if [[ -n "${AUDIT_CMD:-}" ]]; then
  echo "== audit: $AUDIT_CMD"
  if out="$(bash -c "$AUDIT_CMD" 2>&1)"; then echo "ok   audit"; else echo "$out" | tail -n 40; echo "FAIL audit"; FAILED=1; fi
else echo "skip audit: AUDIT_CMD not set in .harness/commands.env"; fi

if docker image inspect "$SEMGREP" >/dev/null 2>&1; then
  echo "== semgrep (advisory; --config auto fetches rules, so it is skipped when offline)"
  if docker run --rm -v "$ROOT:/src:ro" "$SEMGREP" semgrep scan --config auto --error --quiet \
       --exclude node_modules --exclude chat-logs /src 2>&1 | tail -n 40; then echo "ok   semgrep"
  else echo "WARN semgrep reported findings or could not fetch rules (advisory only)"; fi
else echo "skip semgrep: image not pulled"; fi

exit $FAILED
