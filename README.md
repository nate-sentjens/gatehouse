# Gatehouse

Backend API for a multi-tenant event ticketing platform: organizations create
events and sell tickets, attendees buy them, and staff check people in. There
is no frontend. The full spec is in `spec/original.md`, and its testable
restatement (requirements R1–R158) is in `SPEC.md`.

## Run

```sh
docker compose up
```

The API is served at `http://localhost:8080/api`, and `GET /api/health` returns
`{"status":"ok"}` once the app is ready. No `.env` or other setup is needed:
every setting has a non-secret default in `docker-compose.yml` and can be
overridden from the shell, e.g. `ORDER_HOLD_SECONDS=5 docker compose up`.

| Variable                     | Default | Meaning                                         |
| ---------------------------- | ------- | ----------------------------------------------- |
| `ORDER_HOLD_SECONDS`         | `600`   | How long a pending order holds inventory        |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2`     | Base delay for webhook retry backoff            |
| `WEBHOOK_ALLOWED_HOSTS`      | (empty) | Hostnames exempt from the private-address block |
| `LOG_LEVEL`                  | `info`  | Log level for the JSON logs                     |

Data persists across `docker compose restart`. `docker compose down -v` resets it.

**Dev loop:** `docker compose watch` rebuilds and restarts the app when `src/`,
`migrations/` or the lockfile change.

## Tests

| What                                                                    | Command                                                             |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Unit tests (no DB needed)                                               | `npm test`                                                          |
| Typecheck, lint, unit                                                   | `scripts/check.sh --fast`                                           |
| The above plus contract tests of passing features + the one in progress | `scripts/check.sh --full`                                           |
| The above plus the whole black-box contract suite                       | `scripts/check.sh --all`                                            |
| Contract tests only                                                     | `cd tests/contract && APP_URL=http://localhost:8080 npx vitest run` |
| Clean clone boots and passes                                            | `scripts/clean-clone-check.sh`                                      |

The contract tests in `tests/contract/` are written from `SPEC.md` alone, and
each test is named with its requirement id.

## Architecture

TypeScript on Node 22, Fastify 5, PostgreSQL 18, with plain SQL migrations that
run at startup. See `docs/ARCHITECTURE.md` for components, the data model,
request flow and concurrency, and `docs/API.md` for the endpoints as built.

```
src/
  server.ts        entry: config → migrate → listen
  app.ts           Fastify instance: parsers, auth hook, error handler, routes
  config.ts        environment variables
  context.ts       shared deps (config, pool) and request typing
  http/            errors (spec error shape), auth, validation, pagination
  schemas/         strict zod schemas for every request body
  routes/          one module per feature area
  db/              pool + transaction helper, migration runner
  lib/             tokens, time formatting
migrations/        SQL schema; constraints enforce the invariants
```

## Known limitations

- Skeleton only: every route except `/api/health` returns 501 until its slice lands.

## Harness

This repo was built with Claude Code and a harness written before the event.
See `HARNESS.md`.

## Spec traceability

| Feature                    | R-ids             | Contract tests | Status      |
| -------------------------- | ----------------- | -------------- | ----------- |
| F1 Runtime contract        | R1–R16, R157      | —              | not started |
| F2 Auth                    | R29–R38           | —              | not started |
| F3 Orgs and members        | R17–R27, R39–R47  | —              | not started |
| F4 Events and time zones   | R28, R48–R62      | —              | not started |
| F5 Ticket types            | R63–R68           | —              | not started |
| F6 Orders and idempotency  | R74–R87, R98–R103 | —              | not started |
| F7 Payments and expiry     | R88–R96           | —              | not started |
| F8 Refunds and ledger      | R104–R115         | —              | not started |
| F9 Waitlist                | R97, R116–R123    | —              | not started |
| F10 Check-in and attendees | R124–R128         | —              | not started |
| F11 Webhooks               | R140–R153         | —              | not started |
| F12 Event cancellation     | R69–R73           | —              | not started |
| F13 CSV import/export      | R129–R135         | —              | not started |
| F14 Cover images           | R136–R139         | —              | not started |
| F15 Non-functional         | R154–R156, R158   | —              | not started |
