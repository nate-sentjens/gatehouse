---
name: skeleton
description: Create the app skeleton (compose, Dockerfile, schema, 501 route stubs, auth, errors, health) from SPEC.md, fill .harness/commands.env, prove a clean-clone boot, commit.
disable-model-invocation: true
---

# /skeleton: everything parallel work would collide on

**Objective:** a running stack whose shape matches `SPEC.md`, so every later
slice only fills in handlers. Serial; never in a worktree.

**Inputs:** `SPEC.md`, `features.json`, stack choice from Nate (argument) or
the default below.

**Outputs (written now, on the day):**
- `docker-compose.yml`: `db` with a healthcheck; `app` with
  `depends_on: {db: {condition: service_healthy}}`; migrations run on app
  startup; every env var has an inline non-secret default (no `.env`, no
  `env_file`); published port matches `APP_URL` in `.harness/commands.env`.
- App `Dockerfile` (multi-stage, non-root user, `npm ci` from lockfile).
- Dev loop with code reload (`docker compose watch` or a `dev` script run
  against the compose DB). Plain `docker compose up` must still work alone.
- DB schema/migration for the core entities with constraints that enforce
  the SPEC.md invariants (unique, FK, check, NOT NULL).
- Route stubs for every contract-table row returning 501 in the spec's error shape.
- One error handler (spec error shape, no stack traces), auth middleware,
  request validation (schema per route), body size limit, structured JSON
  logging, `GET /health` (or the spec's health path) → 200.
- `.harness/commands.env` filled: `UNIT_CMD`, `TYPECHECK_CMD`, `LINT_CMD`,
  `FORMAT_CMD`, `AUDIT_CMD`, `APP_URL`, `HEALTH_PATH`.
- `README.md` stub (run/test/architecture/harness headings), `docs/API.md`,
  `docs/ARCHITECTURE.md`; add the stack choice to `DECISIONS.md`.

**Boundaries:** no feature logic beyond stubs; don't touch `tests/contract/`.

## Default stack notes (TypeScript + Fastify + Postgres)
- Images: `postgres:18.7-alpine`, `node:22-slim` (pre-pulled; pin what's local).
- Fastify with JSON-schema validation on every route; `bodyLimit` set;
  `setErrorHandler` mapping to the spec error shape; `@fastify/rate-limit`
  for login.
- `pg` with parameterized queries (or a query builder); migrations as plain
  SQL files run at startup inside a transaction with an advisory lock.
- Passwords with `argon2` or `bcrypt`; tokens random 32 bytes, stored hashed.
- Unit tests: `vitest`; typecheck `tsc --noEmit`; lint `eslint`;
  format `prettier --write`; audit `npm audit --omit=dev --audit-level=high`.
- Healthcheck: `pg_isready -U postgres`.

## Steps
1. Write the files above; `npm install` to produce the lockfile.
2. `docker compose up -d --build --wait`, then `curl $APP_URL/health`.
3. `scripts/check.sh --fast` green.
4. `scripts/clean-clone-check.sh` (commit first; it clones HEAD). Fix until it passes.
5. Commit `chore(skeleton): stack, compose, schema, stubs`.

## STOP
Report the stack, the commands filled in, and the clean-clone result. Tell
Nate the next step: `! scripts/contract-unlock.sh` then `/contract-tests`.
