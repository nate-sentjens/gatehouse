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

**Try it** (after `docker compose up`; needs `curl` and `jq`):

```sh
B=http://localhost:8080/api
T=$(curl -s $B/auth/register -H 'content-type: application/json' \
  -d '{"email":"me@example.com","password":"password-123","name":"Me"}' | jq -r .token)
H="authorization: Bearer $T"; J='content-type: application/json'
ORG=$(curl -s $B/orgs -H "$H" -H "$J" -d '{"name":"Demo","slug":"demo"}' | jq -r .org.id)
EV=$(curl -s $B/orgs/$ORG/events -H "$H" -H "$J" -d '{"title":"Gig","description":"",
  "timezone":"Europe/London","starts_at_local":"2027-06-01T19:00:00",
  "ends_at_local":"2027-06-01T22:00:00"}' | jq -r .event.id)
TT=$(curl -s $B/orgs/$ORG/events/$EV/ticket-types -H "$H" -H "$J" \
  -d '{"name":"GA","price_cents":2500,"quantity":100}' | jq -r .ticket_type.id)
curl -s -X POST $B/orgs/$ORG/events/$EV/publish -H "$H"
ORDER=$(curl -s $B/events/$EV/orders -H "$H" -H "$J" -H "Idempotency-Key: demo-1" \
  -d "{\"items\":[{\"ticket_type_id\":\"$TT\",\"quantity\":2}]}" | jq -r .order.id)
curl -s $B/orders/$ORDER/pay -H "$H" -H "$J" -d '{"card_number":"4242424242424242"}'
curl -s $B/me/tickets -H "$H"   # your 2 tickets, with check-in codes
```

Order creation needs an `Idempotency-Key` header. `4242424242424242` pays and
`4000000000000002` is declined (402). Every route is in `docs/API.md`.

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

### Load (R154)

`scripts/load.sh` seeds the R154 dataset once (`scripts/load-seed.sh`: one org
with 100 published events, 5,000 paid orders, 10,000 tickets and 5,000 ledger
entries) and runs `load/smoke.js` in k6 (Docker) with 50 concurrent clients:
10 s ramp, 40 s at 50 VUs. Each iteration hits the public event list and
detail, an order detail, the org order list, the ledger, an event's attendee
list (lists at the default limit), and an order creation on one ticket type.
Thresholds: p95 < 500 ms per endpoint, no 5xx, < 1 % failed.

Final run, 2026-12-05 (`c6e1b85`, fresh database at HEAD, laptop, Docker
Desktop): every threshold passes on all 7 routes; 119,440 requests, 0 failed,
0 5xx.

| Endpoint                                   | p95      | p99      |
| ------------------------------------------ | -------- | -------- |
| `POST /api/events/{id}/orders`             | 119.4 ms | 143.4 ms |
| `GET /api/orgs/{id}/ledger`                | 25.1 ms  | 27.4 ms  |
| `GET /api/orders/{id}`                     | 21.9 ms  | 24.0 ms  |
| `GET /api/orgs/{id}/events/{id}/attendees` | 17.9 ms  | 19.7 ms  |
| `GET /api/orgs/{id}/orders`                | 18.1 ms  | 19.9 ms  |
| `GET /api/events/{id}`                     | 10.2 ms  | 11.8 ms  |
| `GET /api/events`                          | 5.5 ms   | 6.3 ms   |

Order creation is the slowest path because all 50 clients buy the same
ticket type and queue on its row lock (by design, R82). Its expired-hold
lookup starts from the partial index on pending orders and probes order lines
by primary key, so its cost doesn't grow with the type's sales. Before this
change it scanned every order line of the type: 20,219 lines in the first run.

Overload: the DB pool is bounded (`DB_POOL_MAX`, default 20) and statements
time out. A request that can't get a connection within `DB_POOL_WAIT_MS`
gets 503 `service_unavailable` with `Retry-After: 1` instead of hanging
(D21). The run above, repeated with the bounded pool, saw no 503s.

## Architecture

TypeScript on Node 22, Fastify 5, PostgreSQL 18, with plain SQL migrations that
run at startup.

```mermaid
flowchart LR
    C[Client] -->|HTTP JSON /api| F
    subgraph App["app container (one Node process)"]
        F["Fastify: auth hook, id guard,<br/>zod validation, routes"]
        W["Expiry sweeper (1 s)<br/>+ retention pruning"]
    end
    F -->|"bounded pool, transactions,<br/>row locks in id order"| P[(PostgreSQL 18)]
    W --> P
```

Diagrams in `docs/ARCHITECTURE.md`: [core tables](docs/ARCHITECTURE.md#core-tables),
[order lifecycle](docs/ARCHITECTURE.md#order-lifecycle),
[order create and pay](docs/ARCHITECTURE.md#order-create-and-pay). See `docs/ARCHITECTURE.md` for components, the data model,
request flow and concurrency, and `docs/API.md` for the endpoints as built.

API reference:

- [`docs/openapi.yaml`](docs/openapi.yaml): OpenAPI 3.1, incl. webhook payloads.
- Security: [`docs/SECURITY.md`](docs/SECURITY.md) (threat model, controls, red-team results).
- [`docs/api.html`](docs/api.html): the same document pre-rendered (Redoc); open it locally.
- Online viewer: <https://petstore.swagger.io/?url=https://raw.githubusercontent.com/nate-sentjens/gatehouse/main/docs/openapi.yaml> (works once the repo is public).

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
  lib/             tokens, time, orgs/events/orders helpers, inventory + expiry sweeper
migrations/        SQL schema; constraints enforce the invariants
```

## Known limitations

- Login lockout under concurrency (R37): the app was checked directly (12 concurrent
  wrong-password logins → 10 × 401, 2 × 429; correct logins at 9 failures → 200), but the
  contract test only asserts no 5xx and a later 429. Left as is: the tests are locked.
- Security review deferrals (D24): no per-IP rate limit on register/login (only the per-email
  login lockout); pagination cursors are signed but readable, so `seq` gaps reveal volume.
- Security review deferrals for F12/F9/F21 (D33, D38, D39): there's no rate limit on order
  create. So with a reused Idempotency-Key, a user can test promo codes without side effects
  (400 for an invalid code, 409 for a valid one). While the sweeper is releasing an expired
  order's redemption, an order on another ticket type with the same code can get a false 409
  `promo_code_exhausted`. A waitlist join or a promo code create/PATCH racing an event cancel can
  slip in just before the cancel commits. The promo lock-order exception (D33) also covers the
  sweeper; a deadlock is retried 3 times before a 500.
- A ticket transferred to an email with no account goes to whoever registers that email first (registration has no email verification; R231, R235, D36).
- A NUL or control character in a request header (e.g. `Idempotency-Key`) is rejected by Node's HTTP parser before the app sees it: 400 with Node's default body (or a closed connection), not the spec's error shape (R10, R157).
- Security review deferral for F22 (seats, D35): a seat whose pending order has expired but is locked by a
  concurrent pay or cancel shows `available` on the seat map while ordering it returns 409
  `seat_unavailable` until the sweeper releases it (about a second). No seat is ever held or
  sold twice.
- The attendee CSV export (R134) streams in batches of 1,000 tickets, so it isn't one snapshot:
  a ticket checked in or refunded while a large export runs can show either status.
- Seat-waitlist (R228) and seated CSV import rows (R229) have no contract test (tests were
  locked); both were checked against the running stack with a scratch test before commit.
- Token expiry (R31, 24 hours): covered by a unit test of the lifetime and the
  `expires_at > now()` check in the auth query; no black-box test, since it would take 24 hours.

## Spec changes

**delta-1, Addendum A: teams** (`spec/delta-1.md`, SPEC.md R159–R187, D25–D31).

| R-ids     | What changed                                                                                                                   | Feature | Status   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ | ------- | -------- |
| R159–R171 | Nested teams (≤ 5 levels) and team membership with `lead`/`member` roles                                                       | F17     | built    |
| R172–R182 | Staff in teams only see and manage events they cover; events gain `team_id`                                                    | F18     | built    |
| R183–R186 | Leads refund and see the ledger for events they lead; lead-owned webhooks (with F11)                                           | F19     | built    |
| R187      | Error codes `team_too_deep`, `team_cycle`, `team_not_empty`; `already_member` for teams                                        | F17     | built    |
| changed   | R18, R19, R21–R23, R25, R26, R46, R48–R51, R112, R140–R143 now carry the team rules (struck-through originals kept in SPEC.md) | F17–F19 | as above |

**delta-2, Addendum B: commerce** (`spec/delta-2.md`, SPEC.md R188–R245, D32–D40).

| R-ids                       | What changed                                                                                                                                                                        | Feature | Status   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------- |
| R203–R205, R207–R216        | Ticket fees and event tax; per-ticket price snapshot; order breakdown; refund, cancel and ledger amounts                                                                            | F20     | built    |
| R188–R202, R206, R244, R245 | Promo codes: organizer routes, redemption at order create, release on expiry/cancel, concurrency, new error codes                                                                   | F21     | built    |
| R217–R230                   | Reserved seats: seated ticket types, public seat map, seat orders, `seat_unavailable`, waitlist/CSV/transfer rules                                                                  | F22     | built    |
| R231–R243                   | Ticket transfers, new codes, code visibility (R241), `ticket.transferred`, transfer races                                                                                           | F23     | built    |
| changed                     | R48, R51, R63, R64, R67, R70, R74, R93, R98, R99, R106, R114, R115, R120, R124, R127, R129, R130, R134, R144 now carry the delta-2 rules (struck-through originals kept in SPEC.md) | F20–F23 | as above |

## Harness

This repo was built with Claude Code and a harness written before the event.
See `HARNESS.md`.

## Spec traceability

<!-- traceability:start -->

| Feature                                                                        | R-ids                      | Contract tests | Status              |
| ------------------------------------------------------------------------------ | -------------------------- | -------------- | ------------------- |
| F1 Runtime contract                                                            | R1–R16, R157               | 34             | passing (`b7322ca`) |
| F2 Register, log in, log out, tokens, login rate limit                         | R29–R38                    | 17             | passing (`d5cd312`) |
| F3 Orgs, members and roles                                                     | R17, R39–R47               | 20             | passing (`45f14a8`) |
| F4 Events                                                                      | R28, R48–R62               | 30             | passing (`19a8f50`) |
| F5 Ticket types and remaining inventory                                        | R63–R68                    | 16             | passing (`19a8f50`) |
| F6 Orders                                                                      | R74–R87, R98–R103          | 33             | passing (`54ace64`) |
| F7 Mock payments, expiry and order cancellation                                | R88–R96                    | 15             | passing (`54ace64`) |
| F8 Refunds and ledger                                                          | R104–R115                  | 25             | passing (`aecebc0`) |
| F9 Waitlist and promotion on released inventory                                | R97, R116–R123             | 18             | passing (`f3e6d1a`) |
| F10 Check-in and attendee list                                                 | R124–R128                  | 15             | passing (`16c52c8`) |
| F11 Webhooks                                                                   | R140–R153                  | 25             | passing (`fb64fd3`) |
| F12 Event cancellation cascade                                                 | R69–R73                    | 5              | passing (`d1b9b4e`) |
| F13 Attendee CSV import and export                                             | R129–R135                  | 14             | passing (`b0df930`) |
| F14 Event cover images                                                         | R136–R139                  | 8              | passing (`411189b`) |
| F15 Non-functional                                                             | R154–R156, R158            | 8              | passing (`c6e1b85`) |
| F16 Permission matrix across org routes (slice after F4-F13)                   | R18–R27                    | 29             | passing (`ea4680b`) |
| F17 Teams and team membership (delta-1)                                        | R159–R171, R187            | 19             | passing (`3243d4f`) |
| F18 Team-scoped event access and event team_id (delta-1)                       | R172–R182                  | 11             | passing (`415e30d`) |
| F19 Team lead powers                                                           | R183–R186                  | 7              | passing (`b1f1377`) |
| F20 Fees, tax and price breakdown; refund, cancel and ledger amounts (delta-2) | R203–R205, R207–R216       | 7              | passing (`f86f290`) |
| F21 Promo codes                                                                | R188–R202, R206, R244–R245 | 18             | passing (`8381364`) |
| F22 Reserved seats                                                             | R217–R230                  | 10             | passing (`cbca29c`) |
| F23 Ticket transfers, code visibility and transfer races (delta-2)             | R231–R243                  | 12             | passing (`0a7cb2f`) |

Passing: 23 of 23 features. Generated from
`features.json` by `scripts/traceability.sh`; test names per feature are listed there.

<!-- traceability:end -->
