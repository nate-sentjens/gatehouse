---
name: ship
description: Final pre-submission checklist - clean-clone boot with contract tests, load smoke, security scan including chat logs, docs check, chat-log export. Reports pass/fail per item. Never pushes.
disable-model-invocation: true
---

# /ship: prove it boots, holds, and is documented

**Objective:** a PASS/FAIL table Nate can trust before pushing.

**Inputs:** the committed repo (commit everything first; checks use HEAD).

**Boundaries:** do not push, create remotes, or change tests. Fix only what a
check fails on, commit, and re-run that check. If a script is missing or
not executable, report the item as `SKIPPED (not built)`; don't improvise it.

## Checklist (run in order, report each)
0. **Score:** `scripts/check.sh --all` (the whole contract suite, not just the
   passing features). Report passed/failed counts and each failing R-id.
1. **Clean clone:** `scripts/clean-clone-check.sh`: fresh clone into a temp
   dir, `docker compose up -d --build --wait`, contract tests against it, `down -v`.
2. **Load:** `scripts/load.sh` (k6 smoke: failure rate < 1%, no 5xx, p95 bound).
   The stack must be up (`docker compose up -d --wait`).
3. **Security:** `scripts/security.sh` (gitleaks over the repo incl.
   `chat-logs/`, plus `AUDIT_CMD`). Any leak = FAIL; fix and scrub.
4. **Docs:** root files `README.md`, `HARNESS.md`, `DECISIONS.md` exist.
   `README.md` has run (`docker compose up`), how to run the tests,
   architecture, known limitations, API (or link to `docs/API.md`), harness
   (link to `HARNESS.md`), and a spec traceability table with every R-id from
   SPEC.md → test names → status. Cross-check against `features.json`; every
   `passes: true` has evidence. List any R-id missing.
5. **Chat logs:** `scripts/export-logs.sh`, then re-run step 3's gitleaks so
   the exported logs are scanned. Commit `chore: export chat logs`.

## Output
```
| # | Check        | Result | Notes |
|---|--------------|--------|-------|
| 1 | Clean clone  | PASS   | 42/42 contract tests |
...
```

## STOP
Print exactly what Nate runs next (Claude does not run these):
```
git status            # must be clean
git push -u origin main
```
Then: "Open the repo in a browser, logged out, and check README renders."
