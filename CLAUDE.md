# CLAUDE.md

Harness for a one-day spec-driven build. The app is written on the day; this
file, `.claude/`, `scripts/`, and `tests/contract/` scaffolding were written
before the event (tag `harness-pre-event`). See `HARNESS.md`.

## Session start (always, before anything else)

1. Read `SPEC.md` and `features.json` (if they exist).
2. Run `git log --oneline -20` to see what's done.
3. Read `.harness/commands.env` for the stack commands.

## Commands

- All stack-specific commands live in `.harness/commands.env` (empty key = step skipped).
- `scripts/check.sh --fast`: typecheck, lint, unit tests.
- `scripts/check.sh --full`: `--fast`, then the contract tests in scope against
  `APP_URL`: features with `passes: true` plus the one in `.harness/active-feature`.
- `scripts/check.sh --all`: `--fast`, then the whole contract suite (the real score).
- Stack: `docker compose up -d --build --wait` runs DB + app at `APP_URL`. The app
  doesn't reload code; `check.sh --full` rebuilds it (`STACK_UP_CMD`) first.
- A Stop hook runs `check.sh --full` when you finish a turn with changes. If it
  blocks you, fix the failures; don't work around the hook.

## Workflow (Nate triggers each skill by hand)

`/spec` → `/skeleton` → `/contract-tests` → lock → `/slice <id>` ... →
`/spec-delta` (the twist) → `/ship`. Stop where a skill says stop.

## Definition of done (any change)

- `scripts/check.sh --full` is green (contract tests actually ran).
- The `spec-reviewer` subagent reports no correctness gaps on the diff.
- Docs updated (see Docs below), `features.json` updated with evidence.
- Committed with the R-id in the message, e.g. `feat(R4): share list`.

## Rules

- Every spec requirement maps to at least one contract test, named with its R-id.
- Never edit `tests/contract/**`, `.claude/settings.json`, `.claude/hooks/**`, or
  `.harness/contract-lock`. Never run the contract lock/unlock scripts.
  Ask Nate instead; he runs `! scripts/contract-unlock.sh` himself.
- Treat every literal in the spec as tested: paths, field names, casing, status
  codes, error shape, ordering, pagination, defaults, limits.
- When the spec is silent, follow the "Unspecified behaviour" table in `SPEC.md`;
  add a row there (and in `DECISIONS.md`) rather than guessing silently.
- `docker compose up` must work from a clean clone with no `.env`: put
  non-secret defaults inline in compose; migrations run on startup.
- Small commits; one feature per commit. Never push; Nate pushes.
- Privacy gate: git hooks (`.githooks/`) scan every commit and push against a
  private denylist. If a commit is BLOCKED, remove that content; never bypass
  (`--no-verify`, `core.hooksPath`) and never try to read the denylist.

## Security baseline (every route)

- Authentication, plus per-resource authorization: a user must never read or
  modify another user's resource (return 404 or 403 per the spec).
- Validate all input (types, lengths, enums) at the boundary; reject unknown shapes.
- Parameterized queries only. No string-built SQL.
- No secrets in the repo; dev defaults are clearly non-secret.
- Generic error bodies in the spec's error shape; never stack traces or SQL errors.
- Limits: request body size, pagination max page size, login rate limit.

## Concurrency baseline ("correctness under load")

- Enforce invariants in the DB: unique constraints, foreign keys, checks.
- Multi-step writes run in one transaction; no read-modify-write races
  (use `UPDATE ... SET x = x + 1`, `SELECT ... FOR UPDATE`, or constraints + retry).
- Idempotency where the spec implies it (retries must not duplicate).
- Contract tests use `race()` for each invariant concurrency could break.

## Docs (updated with every feature; judges read them)

Submission requires root `README.md`, `HARNESS.md`, `DECISIONS.md`.

- `README.md`: run, how to run tests, architecture, known limitations,
  harness, spec traceability table (generated: `scripts/traceability.sh`).
- `docs/API.md`: every endpoint as built.
- `docs/ARCHITECTURE.md`: components, data model, request flow, concurrency; Mermaid diagrams where a picture beats prose (`check.sh` renders them).
- `DECISIONS.md`: short ADR entries (context, decision, consequence).
