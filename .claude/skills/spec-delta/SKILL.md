---
name: spec-delta
description: Handle a mid-event spec change (the twist) - record it verbatim, extend SPEC.md, list impact, get Nate's approval, update contract tests first, then implement serially with the full suite green.
disable-model-invocation: true
---

# /spec-delta: the twist, handled cleanly

**Objective:** absorb new or changed requirements without breaking anything
already passing, and leave a legible trail (spec → tests → code → docs).

**Input:** the new requirement text Nate pastes after `/spec-delta`.

**Boundaries:** no code before Nate approves the impact list. No worktrees
(twists touch shared schema). Never delete an old test without a SPEC.md
change that explicitly supersedes it.

## Phase A: understand (then STOP)
1. Save the text verbatim to `spec/delta-<n>.md` (n = next number).
2. Append new requirements to `SPEC.md` as `R<n+1>..` with a
   "(delta-<n>)" tag. For changed requirements, keep the old text struck
   through (`~~old~~`) and add the new text with "(changed in delta-<n>)".
   Add contract-table rows, invariants and decision rows as in `/spec`.
3. Add features to `features.json` (`passes: false`); reset `passes` to false
   for any feature whose requirements changed.
4. Write the **impact list** in your reply:
   - tables/columns/constraints touched (and the migration needed)
   - routes added/changed
   - contract tests to add / modify (by name)
   - docs touched
   - risks to existing behaviour
5. STOP: "Nate: approve the impact list, then run `! scripts/contract-unlock.sh`."

## Phase B: tests first (after approval and unlock)
6. Add new contract tests and modify changed ones. Put
   `// delta-<n>: <why>` on every added or changed test.
7. Run them: new and changed ones should fail, untouched ones still pass.
8. Commit `test(delta-<n>): contract tests for R..`. STOP: "Nate: run
   `! scripts/contract-lock.sh`."

## Phase C: implement (after re-lock)
9. Implement serially, one feature at a time, following `/slice` steps 2–7
   (migration must be additive and run on startup from a clean clone).
10. After all: `scripts/check.sh --full` green (old + new), then run the
    `security-reviewer` subagent on the delta's diff (`git diff <pre-delta-sha>`)
    and fix findings of high/critical severity.
11. Docs: "Spec changes" section in README (or `docs/API.md`) listing each
    delta R-id and what changed; `DECISIONS.md` entries for choices.
12. Commit `feat(delta-<n>): ...`.

## STOP
Report R-ids added/changed, tests added/changed, suite status, reviewer result.
