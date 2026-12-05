# Contract tests

Black-box HTTP tests written from `SPEC.md` only (never from the app source).
They are the stand-in for the organisers' hidden test suite.

- Run: `cd tests/contract && APP_URL=http://localhost:8080 npx vitest run`
  (or `scripts/check.sh --full`, which probes `APP_URL` first).
- Name every test with its requirement id: `it("R3: rejects missing title with 400", ...)`.
- `lib/client.ts`: `api()`, `get/post/put/patch/del`, `uniq()`, `expectError()`.
- `lib/race.ts`: `race(n, fn)` fires n requests at once; `byStatus()` tallies.
- Locked: while `.harness/contract-lock` exists, Claude cannot edit this
  directory (hook) and `scripts/check.sh` fails if its hash changes.
  Nate unlocks with `! scripts/contract-unlock.sh` and re-locks with
  `! scripts/contract-lock.sh`.
