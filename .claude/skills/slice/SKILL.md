---
name: slice
description: Implement exactly one feature from features.json end to end, verify with check.sh --full and the spec-reviewer subagent, update docs, mark it passing with evidence, commit as feat(R<n>).
disable-model-invocation: true
argument-hint: <feature-id>
---

# /slice <feature-id>: one feature, proven

**Objective:** the feature's contract tests go green without breaking any
other test, and the evidence is recorded.

**Inputs:** the feature id (`$ARGUMENTS`), `features.json`, `SPEC.md`,
`git log --oneline -20`.

**Outputs:** code + unit tests, updated docs, `features.json` entry with
`passes: true` and evidence, one commit.

**Boundaries:**
- Only this feature's R-ids. Note other gaps you see; don't fix them here.
- If the feature's tests fail only because another feature isn't built (e.g.
  the fixtures register users or create orgs), STOP and tell Nate which
  feature to slice first.
- Never edit `tests/contract/**` (locked). If a contract test looks wrong,
  STOP and tell Nate which test and why, quoting SPEC.md.
- Shared files (schema, router, middleware, compose): keep edits minimal and
  mention them in the commit body (they cause merge conflicts in worktrees).

## Steps
0. `echo $ARGUMENTS > .harness/active-feature`. This puts the feature's
   contract tests in scope for `check.sh --full` and the Stop hook, next to
   those of every feature already passing. A test naming R-ids of several
   features runs once all of them are in scope.
1. Read `features.json` for `$ARGUMENTS`, its `spec_refs` rows in SPEC.md, and
   its contract tests. Read `git log --oneline -20`.
2. Implement end to end: migration (if needed), validation, authz check
   (owner/share), handler, DB access in a transaction where invariants apply.
   Add unit tests where logic warrants them (pure rules, edge cases).
3. Run `scripts/check.sh --full` (it prints the scope). Iterate until green. If it prints "stack not
   reachable", start it (`docker compose up -d --build --wait`) and re-run:
   a skipped contract run is not green.
4. Run the `spec-reviewer` subagent with: the feature's R-ids, the list of
   changed files (`git diff --name-only`), and SPEC.md. Fix every
   correctness gap it reports; re-run step 3.
5. Update docs: `docs/API.md` (endpoints as built), `docs/ARCHITECTURE.md` if
   structure changed, `DECISIONS.md` for any choice made. If the feature
   changes the data model, a lifecycle or a key flow, update the matching
   Mermaid diagram (`erDiagram`, `stateDiagram-v2`, `sequenceDiagram`).
6. Update `features.json` for this feature: `passes: true` only if its
   contract tests passed in step 3; `evidence`: `{ "tests": [names],
   "check": "check.sh --full green", "commit": "<sha>" }`. (Commit first,
   then record the SHA in a follow-up amend-free commit or the next slice.)
   Then run `scripts/traceability.sh` to regenerate the README table;
   `check.sh` fails while it is out of date. Never edit the table by hand.
7. Commit: `feat(R<n>[,R<m>]): <what>`; body lists tests made green.

## STOP
Report: tests now passing, reviewer result, commit SHA, next suggested
feature. After every 2–3 slices, recommend: "Nate: run the security-reviewer
subagent on the last few commits."
