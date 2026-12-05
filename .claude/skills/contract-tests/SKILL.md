---
name: contract-tests
description: Write black-box HTTP contract tests in tests/contract from SPEC.md only, one or more per R-id, including auth, cross-user, validation and race() tests. Requires the contract lock to be off.
disable-model-invocation: true
---

# /contract-tests: SPEC.md → executable contract

**Objective:** our own version of the hidden test suite. If these pass, the
app matches every literal in `SPEC.md`.

**Precondition:** `.harness/contract-lock` must NOT exist. If it does, STOP and
tell Nate: "Run `! scripts/contract-unlock.sh` first." Do not try to remove it.

**Inputs:** `SPEC.md` (requirements, contract table, invariants, decisions).
`tests/contract/lib/client.ts` and `lib/race.ts`.

**Outputs:** `tests/contract/*.test.ts` (one file per feature or resource),
`features.json` `tests` fields filled, a commit.

**Boundaries:**
- Black box: do NOT read the app source (`src/`, `app/`, etc.). Only HTTP.
- Don't change `lib/` helpers except `expectError()`'s error-shape check,
  which you fill in from SPEC.md once.
- Tests must be independent: create their own users/data with `uniq()`;
  never depend on order or on a clean database.

## Coverage per requirement (name every test with its R-id)
- Happy path: exact status, exact field names/types, defaults applied.
- Validation: each required field missing, wrong type, too long → 400 + error shape.
- Unauthenticated (no token, bad token) → 401.
- Another user's resource → the SPEC.md status (404 by default), for read,
  update and delete.
- Not found → 404 with error shape.
- Ordering and pagination literals: default page size, max, stable order.
- Each invariant in SPEC.md's concurrency section: a `race()` test, e.g.
  `race(20, i => post(...))` then assert `byStatus()` and the final state
  (unique positions, counter equals successes, no 500s).
- Rate limits: exceed the limit and expect the spec's status.

Example:
```ts
it("R7: concurrent adds get unique positions", async () => {
  const res = await race(20, (i) => post(`/lists/${id}/items`, { text: `i${i}` }, token));
  expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
  const items = (await get(`/lists/${id}/items`, token)).body.items;
  expect(new Set(items.map((x: any) => x.position)).size).toBe(items.length);
});
```

## Steps
1. Fill in `expectError()` for the spec's error shape.
2. Write the tests. Run them against the stub stack:
   `cd tests/contract && APP_URL=... npx vitest run`. Red is expected; make
   sure failures are assertion failures, not test bugs (syntax, wrong URL).
3. Update `features.json` → `tests`: test names per feature.
4. Commit `test: contract tests for R1..Rn`.

## STOP
Report test counts per R-id and any R-id without a test (should be none).
Tell Nate: "Run `! scripts/contract-lock.sh`, then start `/slice F1`."
