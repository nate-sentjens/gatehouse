#!/usr/bin/env bash
# Privacy gate: blocks personal or unrelated-business names from reaching this
# (eventually public) repo. Terms come from a PRIVATE denylist outside the repo:
#   ${HARNESS_DENYLIST:-$HOME/.config/harness/denylist.txt}
# (one case-insensitive fixed string per line; '#' comments).
# Output names the file:line and the denylist entry NUMBER only. It never prints
# the term or the matching line, so a scan can't leak into a chat transcript.
# It also blocks the local OS username (home paths), and checks that commit author and committer emails are GitHub noreply addresses.
#
# Usage: scripts/privacy-scan.sh --staged          (git pre-commit hook)
#        scripts/privacy-scan.sh --range A..B      (git pre-push hook)
#        scripts/privacy-scan.sh --tree            (working tree incl. untracked + chat-logs/)
#        scripts/privacy-scan.sh --history         (every commit reachable from any ref)
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
DL="${HARNESS_DENYLIST:-$HOME/.config/harness/denylist.txt}"
if [[ ! -r "$DL" ]]; then
  echo "privacy-scan: denylist not found at $DL (create it; see HARNESS.md)" >&2; exit 1
fi
TERMS=(); NAMES=()
while IFS= read -r t; do
  [[ -n "$t" && "$t" != \#* ]] && { TERMS+=("$t"); NAMES+=("denylist entry #${#TERMS[@]}"); }
done < "$DL"
# The local OS username (it appears in home paths) is always blocked too.
LOCAL_USER="$(id -un 2>/dev/null || true)"
[[ ${#LOCAL_USER} -gt 3 ]] && { TERMS+=("$LOCAL_USER"); NAMES+=("the local OS username"); }
HITS=0

# scan_stream <label>: reads text on stdin, reports entry numbers only.
scan_stream() {
  local label="$1" text i
  text="$(cat)"
  for i in "${!TERMS[@]}"; do
    if grep -qiF -- "${TERMS[$i]}" <<<"$text"; then
      echo "  BLOCKED: ${NAMES[$i]} found in $label" >&2; HITS=$((HITS+1))
    fi
  done
}
# scan_file <path> <label>: reports label:line and entry number, never content.
scan_file() {
  local f="$1" label="$2" i ln
  for i in "${!TERMS[@]}"; do
    if grep -qiF -- "${TERMS[$i]}" "$f" 2>/dev/null; then
      HITS=$((HITS+1))
      for ln in $(grep -niF -- "${TERMS[$i]}" "$f" 2>/dev/null | cut -d: -f1 | head -n 5); do
        echo "  BLOCKED: ${NAMES[$i]} at $label:$ln" >&2
      done
    fi
    if grep -qiF -- "${TERMS[$i]}" <<<"$label"; then
      echo "  BLOCKED: ${NAMES[$i]} in file name $label" >&2; HITS=$((HITS+1))
    fi
  done
}
check_identity() {
  local range="$1" bad
  bad="$(git log --format='%ae%n%ce' "$range" 2>/dev/null | sort -u | grep -v '@users\.noreply\.github\.com$' || true)"
  if [[ -n "$bad" ]]; then
    echo "  BLOCKED: commits in $range use a non-noreply author/committer email ($(wc -l <<<"$bad" | tr -d ' ') address(es))." >&2
    echo "  Fix: git config user.email <id>+<login>@users.noreply.github.com, then rewrite those commits." >&2
    HITS=$((HITS+1))
  fi
}

case "${1:-}" in
  --staged)
    TMPF="$(mktemp)"; trap 'rm -f "$TMPF"' EXIT
    while IFS= read -r f; do
      git show ":$f" > "$TMPF" 2>/dev/null && scan_file "$TMPF" "$f"
    done < <(git diff --cached --name-only --diff-filter=ACMR) ;;
  --range)
    RANGE="${2:?--range needs A..B or a ref}"
    git log -p --no-color --format='%an%n%ae%n%cn%n%ce%n%B' "$RANGE" | scan_stream "commits $RANGE (messages, identities or diffs)"
    check_identity "$RANGE" ;;
  --tree)
    while IFS= read -r f; do [[ -f "$f" ]] && scan_file "$f" "$f"; done \
      < <({ git ls-files -co --exclude-standard; [[ -d chat-logs ]] && find chat-logs -type f; } | sort -u) ;;
  --history)
    git log --all -p --no-color --format='%an%n%ae%n%cn%n%ce%n%B' | scan_stream "repo history (all refs)"
    check_identity --all ;;
  *) echo "usage: $0 --staged | --range A..B | --tree | --history" >&2; exit 64 ;;
esac

if [[ $HITS -gt 0 ]]; then
  echo "privacy-scan: $HITS problem(s). Remove or rename the content, then retry. Never print the denylist." >&2
  exit 1
fi
echo "privacy-scan ${1}: clean (${#TERMS[@]} terms checked: denylist + local username)"
