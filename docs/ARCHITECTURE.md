# Architecture

## Components

A single Node.js process (Fastify 5, TypeScript) plus PostgreSQL 18, both
started by `docker compose up`. The app waits for the DB, applies SQL
migrations under an advisory lock, and then listens on `:8080`. Background
work runs in the same process: the order-expiry sweeper (every second,
`src/lib/inventory.ts`) and the webhook worker (every 200 ms,
`src/lib/webhooks.ts`, SSRF rules in `src/lib/ssrf.ts`).

| Path                     | Role                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/server.ts`          | Entry point: config, DB wait, migrations, listen, graceful shutdown                                                                                                                                                                                                                                           |
| `src/app.ts`             | Builds the Fastify instance: body parsers, multipart, auth hook, error and 404 handlers, `/api` routes                                                                                                                                                                                                        |
| `src/http/errors.ts`     | `AppError`, the spec's error codes, and `toErrorResponse`, which maps every thrown value to `{"error":{"code","message"}}` with no internals                                                                                                                                                                  |
| `src/http/auth.ts`       | `onRequest` hook: Bearer token → session lookup (SHA-256 hash, not expired, not revoked)                                                                                                                                                                                                                      |
| `src/http/validation.ts` | `parseBody` / `parseQuery` with strict zod schemas                                                                                                                                                                                                                                                            |
| `src/http/pagination.ts` | `limit`/`cursor` parsing; HMAC-signed, list-scoped cursors; `toPage`                                                                                                                                                                                                                                          |
| `src/schemas/`           | One strict schema per request body                                                                                                                                                                                                                                                                            |
| `src/routes/`            | One module per feature area (auth, orgs, events, orders, refunds, waitlist, attendees, covers, webhooks)                                                                                                                                                                                                      |
| `src/lib/`               | Helpers: tokens, argon2id password hashing, `user`/`org` serializers, time formatting, org authz (`requireMember`, `requireOwner`), event/ticket-type views and lookups, DST-aware local times (`localtime.ts`), inventory locks and the expiry sweeper (`inventory.ts`), idempotency keys (`idempotency.ts`) |
| `src/db/`                | `pg` pool, `withTx` (retries serialization failures and deadlocks), migration runner                                                                                                                                                                                                                          |
| `migrations/`            | Plain SQL, applied in name order, one transaction per file                                                                                                                                                                                                                                                    |

## Request flow and error precedence

The spec requires 401 → 404 → 403 → 400 → 409 (R13), so the stages run in
that order:

1. **onRequest: auth.** Routes are authenticated unless they set
   `config: { auth: "none" }`. A missing, invalid, expired or revoked token
   gets 401 before the body is read.
2. **Body parsing never fails.** Invalid JSON, or a content type the route
   doesn't accept, becomes a sentinel value. A body over 1 MB is rejected with
   413 at this stage.
3. **Handler.** It loads the resource and checks tenancy, which gives 404 to
   non-members and for missing resources (`requireMember` / `requireOwner` in
   `src/lib/orgs.ts` for org routes). Then it checks the caller's role
   (403), then validates the body with `parseBody` (400), then runs the
   business rules (409).
   Event-scoped routes call `eventScope` + `loadVisibleEvent` from
   `src/lib/access.ts` instead of `requireMember` (see below).
4. **Error handler.** Every throw goes through `toErrorResponse`. Unknown
   errors become a generic 500 `internal_error`; the details are logged and
   never returned.

Logs are JSON lines (pino). `Authorization`, cookies and idempotency keys are
redacted. Request and response bodies are never logged, so passwords and card
numbers never appear (R155).

### Team-scoped event access (delta-1, D25)

`src/lib/access.ts` is the only definition of which events a member can
see. `eventScope` resolves, once per request, the caller's org role and the
subtrees of their teams (one recursive CTE over `team_members` and
`teams.parent_team_id`). From that scope:

- `canSeeTeam` / `loadVisibleEvent`: owner, or staff in no team, see all;
  otherwise `team_id IS NULL` or the team is in a covered subtree. A hidden
  event is 404 (R176). Used by every `/orgs/{orgId}/events/{eventId}/...`
  route.
- `visibleEventSql`: the same rule as a SQL predicate with the resolved ids
  as parameters; the org event list and org order list use it (R177).
- `orderAccess` (orders): the buyer always (R178); otherwise an org member
  who can see the order's event; else 404.
- `leadsTeam` / `ledEventSql`: the same over teams the caller leads (R172);
  used by event moves (R182) and, with F19, refunds and the ledger.

```mermaid
flowchart TD
    R[Event-scoped request] --> M{Org member?}
    M -- no --> N404[404]
    M -- yes --> O{Owner, or staff<br/>in no team?}
    O -- yes --> OK[Allowed]
    O -- no --> T{"event.team_id null, or in the<br/>subtree of one of the caller's teams?"}
    T -- yes --> OK
    T -- no --> H404[404, never 403]
```

## Data model

See `migrations/001_init.sql`. Every list table has
`seq bigint generated always as identity`. Lists are ordered by `seq`
ascending (oldest first, R15), and a cursor is a signed `seq` bound to one list.

| Table                                                                  | Notes                                                                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `users`                                                                | Unique `lower(email)` (R34)                                                                                               |
| `sessions`                                                             | `token_hash` (SHA-256), `expires_at` (24 h), `revoked_at` (logout)                                                        |
| `login_failures`                                                       | Sliding-window lockout per lowercased email (R37)                                                                         |
| `orgs`, `memberships`                                                  | `slug` unique with a regex check; PK `(org_id, user_id)`; `role` check                                                    |
| `events`, `event_covers`                                               | Local and UTC times; `ends_at > starts_at` check; status enum                                                             |
| `ticket_types`                                                         | `sold_count`, `held_count`, and the check `sold_count + held_count <= quantity`                                           |
| `orders`, `order_items`                                                | Status enum; `org_id` denormalised for the org order list; per-line price snapshot: price, discount, fee, tax (delta-2)   |
| `tickets`                                                              | `code` unique and random; status enum; `price_cents` snapshot; `order_id` null for comps                                  |
| `refunds`, `refund_tickets`                                            | `ticket_id` unique, so a ticket is refunded at most once                                                                  |
| `ledger_entries`                                                       | Append-only (a trigger blocks UPDATE and DELETE); one `payment` per order                                                 |
| `teams`, `team_members` (delta-1)                                      | Parent in the same org (composite FK); one role per (team, user); memberships cascade from org membership and team delete |
| `idempotency_keys`                                                     | PK `(user_id, operation, key)`; fingerprint plus stored response                                                          |
| `waitlist_entries`                                                     | PK `(ticket_type_id, user_id)`; position = rank by `seq`                                                                  |
| `webhooks`, `webhook_events`, `webhook_deliveries`, `webhook_attempts` | Outbox: one logical delivery per `(webhook, event)`; one row per HTTP attempt                                             |

### Core tables

Webhook and session tables are left out; the table above lists them.

```mermaid
erDiagram
    users ||--o{ memberships : "belongs to"
    orgs ||--o{ memberships : has
    orgs ||--o{ events : runs
    events ||--o{ ticket_types : sells
    users ||--o{ orders : places
    events ||--o{ orders : "ordered for"
    orders ||--|{ order_items : "lines (PK order_id, ticket_type_id)"
    ticket_types ||--o{ order_items : ""
    orders |o--o{ tickets : issues
    ticket_types ||--o{ tickets : ""
    orders ||--o{ refunds : ""
    refunds ||--|{ refund_tickets : covers
    tickets ||--o| refund_tickets : "refunded at most once"
    orders ||--o{ ledger_entries : "one payment"
    refunds ||--o| ledger_entries : "one refund entry"
    users ||--o{ idempotency_keys : "PK user, operation, key"
    ticket_types ||--o{ waitlist_entries : ""
    ticket_types ||--o{ seats : "seated types (F22)"
    orders |o--o{ seats : "holds"
    tickets |o--o| seats : "sold as"
    orgs ||--o{ teams : "nested, max 5 levels"
    teams |o--o{ teams : parent
    teams ||--o{ team_members : ""
    memberships ||--o{ team_members : "cascade"
    teams |o--o{ events : "team_id (null = no team)"
    events ||--o{ promo_codes : "code unique per event"
    promo_codes ||--o{ promo_redemptions : "live only"
    orders ||--o| promo_redemptions : "while pending or paid"

    events {
        uuid org_id
        uuid team_id "null = no team; FK (org_id, team_id)"
        int tax_rate_bps "0-2500 (delta-2)"
        text status "draft | published | cancelled"
    }
    teams {
        uuid org_id
        uuid parent_team_id "FK (org_id, parent_team_id)"
    }
    team_members {
        uuid team_id "PK team_id, user_id"
        uuid user_id "FK (org_id, user_id) to memberships"
        text role "lead | member"
    }
    ticket_types {
        int fee_cents "0-100000000 (delta-2)"
        int quantity
        int sold_count
        int held_count "check sold + held <= quantity"
    }
    promo_codes {
        text code "upper case"
        int max_redemptions "null = unlimited"
        int redemptions "check 0 <= redemptions <= max"
    }
    promo_redemptions {
        uuid promo_code_id "UNIQUE (promo_code_id, user_id)"
        uuid order_id "unique; deleted on release"
    }
    orders {
        text status
        text promo_code "upper case or null (delta-2)"
        timestamptz expires_at
        uuid org_id "denormalised"
    }
    tickets {
        text code "unique, random"
        text status "valid | checked_in | void"
        int price_paid_cents "snapshot (delta-2)"
        int fee_cents "snapshot"
        int tax_cents "snapshot"
        int refunded_cents "null until void"
        int transfer_count "0-3 (F23)"
        text seat "label or null (F22)"
    }
    seats {
        text label "unique per type, ignoring case"
        int position "creation order"
        uuid order_id "set while held or sold"
        uuid ticket_id "set once sold"
    }
    order_items {
        int unit_price_cents "snapshot at order create"
        int unit_discount_cents
        int unit_fee_cents
        int unit_tax_cents "half-up, integer maths"
    }
    ledger_entries {
        text type "payment | refund; append-only"
        int amount_cents
    }
```

## Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: create, total > 0 (holds stock)
    [*] --> paid: create, total = 0 (tickets issued)
    pending --> paid: pay, card 4242… (tickets + payment entry)
    pending --> cancelled: cancel (releases hold)
    pending --> expired: expires_at passed (sweeper or next write)
    paid --> partially_refunded: refund some tickets
    paid --> refunded: refund all tickets
    partially_refunded --> partially_refunded: refund more
    partially_refunded --> refunded: last tickets refunded
    cancelled --> [*]
    expired --> [*]
    refunded --> [*]
```

Pay or cancel after `expires_at` returns 409 `invalid_order_state`, even while
the row still says `pending` (R95, D22).

## Concurrency

The DB enforces invariants wherever a constraint can express them (SPEC.md §3):

- **No overselling (R82).** Inventory changes are guarded single-row updates on
  `ticket_types` inside the order's transaction, such as
  `held_count = held_count + n WHERE sold_count + held_count + n <= quantity`.
  The check constraint is the backstop.
- **Expired holds (R80, R94).** Reads compute live holds from unexpired
  pending orders and never write. Inventory writes lock the ticket types in id
  order, then release past-due holds on them (`FOR UPDATE SKIP LOCKED` on the
  orders), then check the counters. A sweeper expires the rest every second
  (D8, D17).
- **Idempotent order creation and refunds (R84–R87, R110).** The key row is
  inserted in the work's transaction (`src/lib/idempotency.ts`). A concurrent
  duplicate waits on the primary key, then replays the stored 201 or, if the
  first request rolled back, proceeds.
- **Lock, then clock (R95).** `now()` is the transaction's start time, so
  expiry and sales-window checks made after waiting on a lock read
  `clock_timestamp()` after the lock instead (D22). A pay that waited past
  `expires_at` gets 409, never a charge.
- **Refunds (R104–R111).** A refund locks the order, then its tickets, then
  their ticket types (D17 order) in one transaction. Duplicate refunds of a
  ticket serialise on the order row; refund vs check-in serialises on the
  ticket row, so a ticket is never both void and checked in (D23).
- **Promo codes (F21, R197–R200).** The code's row lock serialises its
  redemptions; it is taken after the ticket-type locks (order create, expiry,
  order cancel and event cancel all lock types first, then codes in id order).
  The cap is a conditional increment plus a check constraint; one live
  redemption per user is a plain unique key on rows that exist only while
  the order is live. Release deletes the row and decrements by what it
  deleted, so racing releasers never double-count (D33).
- **Ticket transfers (F23, R242).** A transfer locks only the ticket row,
  selected by id *and* holder email (`FOR UPDATE`). Two transfers, a check-in
  with the old code (which locks `WHERE code = …`) and a refund (order →
  tickets) all queue on that row. The loser re-reads it after the lock: the
  holder no longer matches (404), the code no longer matches (404), or it's
  void or checked in (409). The order is never locked, so there's no cycle
  with refunds (D36).
- **Seats (F22, R224, R227).** Order create checks the requested seats with
  `SELECT … FOR UPDATE` (seat id order) under the ticket-type locks, after
  expired holds are released, then claims them with one conditional
  `UPDATE seats SET order_id = … WHERE … AND order_id IS NULL`; a short row
  count is 409 `seat_unavailable` and the transaction rolls back. Every
  release point (expiry, unpaid cancel, refund, event cancel) clears
  `order_id`/`ticket_id` under the same ticket-type locks, and waitlist
  promotion on a seated type takes the first free seat (D35).
- **Waitlist (F9, R116–R123).** Joins lock the ticket-type row, so
  positions are dense and duplicates serialise (the primary key is the
  backstop). Promotion runs inside every releasing transaction (order
  cancel, expiry, refund) under the ticket-type locks it already holds, so a
  released unit is never on public sale while someone waits, and each unit
  promotes one person. It reads the event status after those locks, so it
  never promotes into an event whose cancel has committed (D39).
- **Event cancel (F12, R69–R73).** One transaction: event `FOR NO KEY UPDATE`
  (not `FOR UPDATE`, which would block the foreign-key checks of inserts in
  pay, refund and check-in and deadlock with them) →
  the event's live orders in id order → their tickets → ticket types in id
  order. Order creation takes the event `FOR SHARE` first, so it waits and
  then sees `cancelled` (404). Pay, order cancel and refunds take order →
  tickets → ticket types, the same direction, and check-in takes only the
  ticket row, so none can deadlock with the cascade. The sweeper takes
  orders with `SKIP LOCKED`. No org row lock is taken; if one is ever needed
  it must come first (D38).
- **Overload (R154).** The DB pool is bounded and statements time out; a
  request that can't get a connection in time gets 503 with `Retry-After`
  rather than hanging (D21).
- **Exactly once.** Unique keys give exactly-once behaviour for payment ledger
  entries, refunded tickets, waitlist membership and webhook deliveries.
- **Webhook delivery (R150).** The outbox rows commit with the action that
  caused them; `UNIQUE (webhook_id, event_id)` makes one logical delivery per
  pair. Workers lease rows with `FOR UPDATE SKIP LOCKED` and bump `attempts`
  in the same statement, so two workers (or a restart) never send the same
  attempt twice at once; a lease that isn't settled within 30 s is retried
  with the same payload `id`, so receivers can de-duplicate. A deleted
  webhook cascades its pending deliveries away (D11).
- **One account per email (R34).** A unique index on `lower(email)` settles
  concurrent registrations. The loser's `23505` becomes 409 `email_taken`.
- **Login lockout (R37).** A per-email `pg_advisory_xact_lock` serialises the
  count-and-record step in `login_failures`, after the password check. Concurrent bad logins can't all
  get under the limit, and the slow hash runs before the lock is taken.
- **Last owner (R47).** Member PATCH and DELETE read the caller's role
  before taking the org row lock (`FOR UPDATE`). Under the lock they load the
  target, count owners and apply the last-owner rule, and only then re-check
  that the caller is still an owner. When two owners demote each other at
  once, the second therefore gets 409 `last_owner` (D18).
- **Event edits vs cancel (R54).** Event and ticket-type writes lock the event
  row, so a cancel and a publish or edit run one after the other (D20).
- **Event `team_id` (delta-1, D30).** Event create and a PATCH that sends
  `team_id` take the org row `FOR SHARE` before touching the event row
  (org → event, the same order everywhere), so a team delete, which holds
  the org row `FOR UPDATE`, can't race an event into the team it deletes.
- **Permission decisions under the org lock (delta-1).** A refund re-checks
  the caller's access (D27) inside its transaction after taking the org row
  `FOR SHARE`; event create re-reads the caller's scope there when it sets a
  `team_id`. Team membership changes hold the org row `FOR UPDATE`, so a lead
  removed mid-request can't still refund, or create in a team they lost.
- **Team tree and team membership (delta-1).** Every team create, move or
  delete and every team-member add or remove locks the org row, then checks
  depth (≤ 5), cycles and the first/last-team rule against a tree that can't
  change underneath (D30). Two crossing moves: the second sees the first and
  gets 400 `team_cycle`.
- **One org per slug, one membership per user (R40, R44).** The unique `slug`
  constraint and the `(org_id, user_id)` primary key settle races. A
  `23505` error becomes 409 `slug_taken`, and `ON CONFLICT DO NOTHING` gives
  409 `already_member`.
- **State transitions.** Changes such as pending → paid, valid → checked_in and
  valid → void use conditional `UPDATE ... WHERE status = ...` and check the
  number of rows affected.

### Webhook outbox (F11, R145–R150, R185)

The triggering action writes the event and its deliveries in its own
transaction, so a rollback sends nothing and a crash after commit loses
nothing. The worker never holds a transaction while it waits on a receiver.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as API
    participant D as Postgres
    participant W as Webhook worker (200 ms)
    participant R as Receiver

    C->>A: POST /orders/{id}/pay (or refund, check-in)
    A->>D: BEGIN ... state change, ledger entry
    A->>D: INSERT webhook_events (id = payload id)
    A->>D: INSERT webhook_deliveries per subscribed webhook<br/>(org-wide, or lead-scoped and creator leads the event now)<br/>UNIQUE (webhook_id, event_id)
    A->>D: COMMIT
    A-->>C: 200 (never waits for delivery)

    loop every 200 ms, up to 50 in flight
        W->>D: lease due rows FOR UPDATE SKIP LOCKED<br/>attempts += 1, next_attempt_at = now() + 30 s
        W->>W: resolve host, block private ranges, pin the IP
        W->>R: POST {id, type, created_at, data} + signature (5 s, no redirects)
        alt 2xx
            W->>D: INSERT attempt, state = succeeded
        else failure (status, redirect, timeout, blocked)
            W->>D: INSERT attempt, next_attempt_at = now() + base × 2^(n-1)<br/>state = failed after attempt 5
        end
    end
```

### Order create and pay

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as API
    participant D as Postgres
    participant S as Expiry sweeper (1 s)

    C->>A: POST /events/{id}/orders + Idempotency-Key
    A->>D: completed response for (user, key, fingerprint)?
    alt same key and body already done
        D-->>A: stored 201
        A-->>C: 201 (replay)
    else new request
        A->>D: BEGIN, claim key (INSERT ... ON CONFLICT)
        A->>D: event FOR SHARE
        A->>D: lock ticket types in id order (FOR UPDATE)
        A->>D: expire past-due holds on them (clock after lock)
        A->>D: sales window + stock check, held_count += n
        A->>D: INSERT order (pending, expires_at), store response, COMMIT
        A-->>C: 201 {order}
    end

    C->>A: POST /orders/{id}/pay {card_number}
    A->>D: BEGIN, order FOR UPDATE
    A->>D: expires_at > clock_timestamp()? else 409
    A->>D: lock ticket types in id order
    A->>D: status paid, held to sold, issue tickets, payment ledger entry, COMMIT
    A-->>C: 200 {order, tickets}

    loop every second
        S->>D: lock types of past-due orders, expire them, release held_count
    end
```
