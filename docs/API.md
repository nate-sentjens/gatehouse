# API (as built)

The base URL is `http://localhost:8080/api`. Requests and responses are JSON
unless a route says otherwise, and authenticated routes need
`Authorization: Bearer <token>`. Every error has the body
`{"error": {"code": "...", "message": "..."}}`; on 400 `validation_error` it
may also include `details: [{path, message}]`. List routes take `?limit=`
(default 50, max 100) and `?cursor=`, and return
`{"items": [...], "next_cursor": string | null}`, oldest first.

The **Status** column shows what each route returns as built; every listed
route is implemented. The contract for each route is in `SPEC.md` §2.1.

| Method | Path                                                     | Auth                | Status                                     |
| ------ | -------------------------------------------------------- | ------------------- | ------------------------------------------ |
| GET    | `/api/health`                                            | none                | built: `200 {"status":"ok"}`               |
| POST   | `/api/auth/register`                                     | none                | built: `201 {user, token}`                 |
| POST   | `/api/auth/login`                                        | none                | built: `200 {user, token}`                 |
| POST   | `/api/auth/logout`                                       | bearer              | built: `204`                               |
| GET    | `/api/me`                                                | bearer              | built: `200 {user}`                        |
| POST   | `/api/orgs`                                              | bearer              | built: `201 {org}`                         |
| GET    | `/api/orgs`                                              | bearer              | built: `200 {items, next_cursor}`          |
| GET    | `/api/orgs/{orgId}`                                      | member              | built: `200 {org}`                         |
| GET    | `/api/orgs/{orgId}/members`                              | member              | built: `200 {items, next_cursor}`          |
| POST   | `/api/orgs/{orgId}/members`                              | owner               | built: `201 {user, role}`                  |
| PATCH  | `/api/orgs/{orgId}/members/{userId}`                     | owner               | built: `200 {user, role}`                  |
| DELETE | `/api/orgs/{orgId}/members/{userId}`                     | owner               | built: `204`                               |
| POST   | `/api/orgs/{orgId}/teams`                                | owner, lead         | built: `201 {team}` (delta-1)              |
| GET    | `/api/orgs/{orgId}/teams`                                | member              | built: `200 {items, next_cursor}`          |
| PATCH  | `/api/orgs/{orgId}/teams/{teamId}`                       | owner               | built: `200 {team}`                        |
| DELETE | `/api/orgs/{orgId}/teams/{teamId}`                       | owner               | built: `204`                               |
| GET    | `/api/orgs/{orgId}/teams/{teamId}/members`               | member              | built: `200 {items, next_cursor}`          |
| POST   | `/api/orgs/{orgId}/teams/{teamId}/members`               | owner, lead         | built: `201 {team_id, user, role}`         |
| DELETE | `/api/orgs/{orgId}/teams/{teamId}/members/{userId}`      | owner, lead         | built: `204`                               |
| POST   | `/api/orgs/{orgId}/events`                               | owner, staff        | built: `201 {event}`                       |
| GET    | `/api/orgs/{orgId}/events`                               | member              | built: `200 {items, next_cursor}`          |
| GET    | `/api/orgs/{orgId}/events/{eventId}`                     | member              | built: `200 {event, ticket_types}`         |
| PATCH  | `/api/orgs/{orgId}/events/{eventId}`                     | owner, staff        | built: `200 {event}`                       |
| POST   | `/api/orgs/{orgId}/events/{eventId}/publish`             | owner, staff        | built: `200 {event}`                       |
| POST   | `/api/orgs/{orgId}/events/{eventId}/cancel`              | owner               | built: `200 {event}` + cascade             |
| POST   | `/api/orgs/{orgId}/events/{eventId}/ticket-types`        | owner, staff        | built: `201 {ticket_type}`                 |
| PATCH  | `/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}` | owner, staff        | built: `200 {ticket_type}`                 |
| GET    | `/api/events`                                            | none                | built: `200 {items, next_cursor}`          |
| GET    | `/api/events/{eventId}`                                  | none                | built: `200 {event, ticket_types}`         |
| POST   | `/api/events/{eventId}/orders`                           | bearer              | built: `201 {order, tickets}`              |
| POST   | `/api/orders/{orderId}/pay`                              | buyer               | built: `200 {order, tickets}`              |
| POST   | `/api/orders/{orderId}/cancel`                           | buyer               | built: `200 {order}`                       |
| GET    | `/api/orders/{orderId}`                                  | buyer, owner, staff | built: `200 {order, tickets}`              |
| GET    | `/api/me/orders`                                         | bearer              | built: `200 {items, next_cursor}`          |
| GET    | `/api/me/tickets`                                        | bearer              | built: `200 {items, next_cursor}`          |
| GET    | `/api/orgs/{orgId}/orders`                               | owner, staff        | built: `200 {items, next_cursor}`          |
| POST   | `/api/orgs/{orgId}/orders/{orderId}/refunds`             | owner               | built: `201 {refund, order}`               |
| GET    | `/api/orgs/{orgId}/ledger`                               | owner, lead         | built: `200 {items, next_cursor, summary}` |
| POST   | `/api/events/{eventId}/ticket-types/{ttId}/waitlist`     | bearer              | built: `201 {position}`                    |
| DELETE | `/api/events/{eventId}/ticket-types/{ttId}/waitlist`     | bearer              | built: `204`                               |
| GET    | `/api/events/{eventId}/ticket-types/{ttId}/waitlist/me`  | bearer              | built: `200 {position}`                    |
| POST   | `/api/orgs/{orgId}/events/{eventId}/check-in`            | owner, staff        | built: `200 {ticket}`                      |
| GET    | `/api/orgs/{orgId}/events/{eventId}/attendees`           | owner, staff        | built: `200 {items, next_cursor}`          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/attendees/import`    | owner, staff        | built: `200 {imported, errors}`            |
| GET    | `/api/orgs/{orgId}/events/{eventId}/attendees.csv`       | owner, staff        | built: `200 text/csv`                      |
| PUT    | `/api/orgs/{orgId}/events/{eventId}/cover`               | owner, staff        | built: `200 {cover_url}`                   |
| GET    | `/api/events/{eventId}/cover`                            | none                | built: `200` image bytes                   |
| POST   | `/api/orgs/{orgId}/webhooks`                             | owner, lead         | built: `201 {webhook, secret}`             |
| GET    | `/api/orgs/{orgId}/webhooks`                             | owner, lead         | built: `200` list                          |
| DELETE | `/api/orgs/{orgId}/webhooks/{webhookId}`                 | owner, owning lead  | built: `204`                               |
| GET    | `/api/orgs/{orgId}/webhooks/{webhookId}/deliveries`      | owner, owning lead  | built: `200` list                          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/promo-codes`         | owner, staff        | built: `201 {promo_code}`                  |
| GET    | `/api/orgs/{orgId}/events/{eventId}/promo-codes`         | owner, staff        | built: `200 {items, next_cursor}`          |
| PATCH  | `/api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}` | owner, staff        | built: `200 {promo_code}`                  |
| GET    | `/api/events/{eventId}/ticket-types/{ttId}/seats`        | none                | built: `200 {items, next_cursor}`          |
| GET    | `/api/tickets/{ticketId}`                                | current holder      | built: `200 {ticket}`                      |
| POST   | `/api/tickets/{ticketId}/transfer`                       | current holder      | built: `200 {ticket}`                      |

## Auth (F2: R29–R38)

`user` is `{id, email, name, created_at}`. It never includes a password hash or token. `email` is returned as registered.

- `POST /api/auth/register` `{email, password, name}` → `201 {user, token}`.
  `email` must contain one `@` with no whitespace and be at most 254 characters. `password` must be 10–1024 characters. `name` must be 1–200 characters after trimming. Unknown fields → 400 `validation_error`. An email already registered, compared case-insensitively, → 409 `email_taken`.
- `POST /api/auth/login` `{email, password}` → `200 {user, token}`. The email lookup is case-insensitive.
  A wrong password and an unknown email both return 401 `unauthenticated` with the message `Invalid email or password`. After 10 failures for one email within 60 s, every attempt returns 429 `rate_limited` until the oldest failure leaves the window, even with the right password (DECISIONS D3). Each login issues a new token. Earlier tokens stay valid.
- `POST /api/auth/logout` → `204` with no body. It revokes only the token presented.
- `GET /api/me` → `200 {user}`.

Tokens are 256-bit random base64url strings. The server stores only their SHA-256 hash, and they expire after 24 hours. A missing, malformed, unknown, expired or revoked token → 401 `unauthenticated`.

## Orgs and members (F3: R17, R39–R47)

`org` is `{id, name, slug, created_at}`. A member has exactly one role, `owner` or `staff`. Any path id that is not a UUID returns 404 `not_found` on every route, and a non-UUID id in a JSON body returns 400 `validation_error` (D19). Any route under `/api/orgs/{orgId}` returns 404 `not_found` to a caller who is not a member, for an unknown org, and for an id that is not a UUID, so an org's existence never leaks (R12, R27). On owner-only routes a staff member gets 403 `forbidden`.

- `POST /api/orgs` `{name, slug}` → `201 {org}`. The caller becomes its owner. `name` must be 1–200 characters after trimming. `slug` must match `^[a-z0-9-]{3,40}$`. A slug already in use → 409 `slug_taken` (the unique constraint settles concurrent creates).
- `GET /api/orgs` → `200 {items, next_cursor}`: the caller's orgs, oldest org first, each with the caller's `role`.
- `GET /api/orgs/{orgId}` (member) → `200 {org}`.
- `GET /api/orgs/{orgId}/members` (member) → `200 {items: [{user, role}], next_cursor}`, oldest membership first.
- `POST /api/orgs/{orgId}/members` (owner) `{email, role}` → `201 {user, role}`. The email is matched case-insensitively. No user with that email → 404 `not_found`. Already a member, whatever the role → 409 `already_member`.
- `PATCH /api/orgs/{orgId}/members/{userId}` (owner) `{role}` → `200 {user, role}`. The checks run in this order: the caller is not a member → 404, the target is not a member → 404, the caller is staff → 403, the body is invalid → 400, the change would leave no owner → 409 `last_owner` (R13, D18). Setting the role the target already has → 200, unchanged.
- `DELETE /api/orgs/{orgId}/members/{userId}` (owner) → `204`. The checks run in the same order as PATCH.
- Demoting or removing the org's only owner, including yourself → 409 `last_owner`. Owners may demote or remove themselves while another owner remains. All membership changes lock the org row, so two owners demoting or removing each other at once leave exactly one owner. The loser gets 409 `last_owner`.

## Teams (F17, delta-1: R159–R171)

- `team`: `{id, org_id, name, parent_team_id, created_at}`; `parent_team_id` is null for a root team. Names are 1–200 characters and need not be unique.
- `POST /api/orgs/{orgId}/teams` `{name, parent_team_id?}` → `201 {team}`. Root teams: owner only. Child teams: the owner, or the lead of the parent or any of its ancestors. Others → 403. A parent outside the org → 404. A sixth level → 400 `team_too_deep`.
- `GET /api/orgs/{orgId}/teams` (any member) → every team of the org, oldest first.
- `PATCH /api/orgs/{orgId}/teams/{teamId}` (owner) `{name?, parent_team_id?}`, at least one → `200 {team}`. `parent_team_id: null` makes it a root. Itself or a descendant as parent → 400 `team_cycle`; a move that would put any team below level 5 → 400 `team_too_deep`.
- `DELETE /api/orgs/{orgId}/teams/{teamId}` (owner) → `204`, removing its memberships. Child teams or any event on the team → 409 `team_not_empty`.
- `GET .../teams/{teamId}/members` (any member) → `{user, role}` items, oldest first.
- `POST .../teams/{teamId}/members` `{user_id, role: lead|member}` → `201 {team_id, user, role}`. The owner can add anywhere; a lead can add in teams in their subtree, but only users already in a team of that subtree, and never a user's first team (403). A user who isn't an org member → 404. Already in the team, any role → 409 `already_member`.
- `DELETE .../teams/{teamId}/members/{userId}` → `204`. The owner anywhere; a lead in their subtree, but not a user's last team, themselves included (403). Not in the team → 404.
- Removing a user from the org removes them from all its teams.
- Precedence: see SPEC.md §4 and D29. Every change runs under the org row lock (D30).

## Events (F4: R28, R48–R62) and ticket types (R63–R68)

`event` is `{id, org_id, team_id, tax_rate_bps, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, status, cover_url, created_at}`. `ticket_type` is `{id, event_id, name, price_cents, fee_cents, seated, quantity, max_per_order, sales_start, sales_end, remaining, created_at}`. `starts_at`, `ends_at`, `sales_start` and `sales_end` are `YYYY-MM-DDTHH:MM:SSZ`. `cover_url` is `null` until a cover has been uploaded. An event of another org, or an event id that is not a UUID, is 404 on every org route (R12). `team_id` is `null` for an event with no team, and is also returned on the public routes (R179).

**Team-scoped access (F18, delta-1: R172–R182).** Owners, and staff in no team, see every event of the org. Staff in at least one team see only events with no team or whose team is in the subtree of one of their teams; never up or sideways. Every org route that takes an event, or an order of it, answers 404 for an event the caller can't see (get, PATCH, publish, cancel, ticket types, check-in, attendees, CSV, cover, `GET /api/orders/{id}`, pay, cancel). The org event list and org order list are filtered by the same rule. Public routes and a buyer's own orders and tickets ignore teams.

- `POST /api/orgs/{orgId}/events` (owner, staff) `{title, description?, timezone, starts_at_local, ends_at_local, team_id?, tax_rate_bps?}` → `201 {event}` with status `draft`. `tax_rate_bps` (delta-2, R204) is an integer 0–2,500, default 0; settable on PATCH too. `team_id` is a team id or `null` (default). A well-formed id that isn't a team of this org → 404; a malformed one → 400. Staff in teams may only use `null` or a team in their subtrees, else 403 `forbidden`; owners and staff in no team may use any team of the org. Order: 404 → 404 team → 403 → 400. `title` is 1–200 characters, `description` at most 10,000 characters and defaults to `""`. `timezone` must be an IANA name the server knows; anything else → 400 `validation_error`. Local times are `YYYY-MM-DDTHH:MM`, with optional `:SS` and no offset. They are echoed as `YYYY-MM-DDTHH:MM`, with seconds only if non-zero. A time skipped by a DST change → 400 `invalid_local_time`. An ambiguous time resolves to the earlier instant. `ends_at` must be after `starts_at`, else 400 `validation_error`.
- `GET /api/orgs/{orgId}/events` (member) → `200 {items, next_cursor}`: every status, oldest first, only events the caller can see.
- `GET /api/orgs/{orgId}/events/{eventId}` (member) → `200 {event, ticket_types}`, any status; 404 if hidden.
- `PATCH /api/orgs/{orgId}/events/{eventId}` (owner, staff): any subset of the create fields → `200 {event}`. The sent fields are merged with the stored ones and the UTC times are recomputed, so changing `timezone` keeps the local times. Changing `team_id` needs the owner role, or leading both the event's current team and the new one; a lead can't move an event to no team; anyone else who can see the event → 403 `forbidden`. Sending the current `team_id` is not a change. Errors, in order: 404 (event hidden or unknown), 404 (`team_id` not a team of the org), 403 (move not allowed), 400 (`validation_error`, `invalid_local_time`), 409 `event_cancelled`.
- `POST .../events/{eventId}/publish` (owner, staff) → `200 {event}`. An event with no ticket types → 409 `no_ticket_types`. Publishing an already published event → 200, unchanged. A cancelled event → 409 `event_cancelled`.
- `POST .../events/{eventId}/cancel` (owner) → `200 {event}` with status `cancelled`. Staff → 403 `forbidden`. Cancelling again → 409 `event_cancelled`. Cancellation is permanent. Drafts and started events can be cancelled. In the same transaction (F12: R69–R72, R213):
  - every ticket not already void becomes `void` (checked-in tickets included) with `refunded_cents = price_paid_cents + fee_cents + tax_cents`;
  - each paid or partially refunded order becomes `refunded`; if it pays money back, one refund (reason `event_cancelled`), one `refund` ledger entry for the sum, and one `order.refunded` webhook `{order, refund}`. Free orders get no ledger entry;
  - pending orders become `cancelled` (or `expired` if already past their hold) and release their holds;
  - the waitlists of the event's ticket types are cleared; nobody is promoted;
  - then `event.cancelled` fires with `{event}`.
    The public routes then 404 and new orders get 404.
- There is no route to delete an event (R28). `DELETE` → 404.
- `POST .../events/{eventId}/ticket-types` (owner, staff) `{name, price_cents, quantity, max_per_order?, sales_start?, sales_end?, fee_cents?}` → `201 {ticket_type}`. `max_per_order` defaults to 10. `fee_cents` (delta-2, R203) is a per-ticket service fee, 0–100,000,000, default 0; settable on PATCH too. Public responses include `fee_cents` and the event's `tax_rate_bps` (R210). `sales_start` and `sales_end` must be ISO 8601 with `Z` or an offset, and are normalised to UTC. `sales_end` must be after `sales_start`. A cancelled event → 409 `event_cancelled`.
- `PATCH .../ticket-types/{ttId}` (owner, staff): any subset → `200 {ticket_type}`. `null` clears `sales_start` or `sales_end`. Lowering `quantity` below sold + held → 409 `quantity_below_sold`. A ticket type of another event → 404.
- `GET /api/events` (no auth) `?org=slug` → `200 {items, next_cursor}`: published events only, oldest first. An unknown slug gives an empty list.
- `GET /api/events/{eventId}` (no auth) → `200 {event, ticket_types}` for a published event. A draft, cancelled or unknown event → 404.

## Orders, payments and tickets (F6: R74–R87, R98–R103; F7: R88–R96)

`order` is `{id, user_id, event_id, items: [{ticket_type_id, quantity, seats, unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents}], promo_code, subtotal_cents, discount_cents, fees_cents, tax_cents, total_cents, status, expires_at, card_last4, created_at}`. `ticket` is `{id, order_id, ticket_type_id, event_id, holder_email, holder_name, code, seat, status, price_paid_cents, fee_cents, tax_cents, refunded_cents, transfer_count, checked_in_at, created_at}` (`code` is omitted where the caller may not see it, R241).

**Pricing (F20, delta-2: R205–R209, D34).** Each order line is priced when the order is created and never changes afterwards: unit price, unit discount (promo codes, F21), unit fee and unit tax = `(price − discount + fee) × tax_rate_bps / 10,000`, rounded to the nearest cent with halves up. `subtotal_cents`, `discount_cents`, `fees_cents` and `tax_cents` are sums over the order's tickets; `total_cents = subtotal − discount + fees + tax`. An order is free (created `paid`, with `expires_at: null`, D8; waitlist promotions too) only when `total_cents` is 0, so a price-0 ticket with a fee is not free. Tickets copy their line's snapshot when issued (`price_paid_cents` = price − discount). `refunded_cents` is `null` until the ticket is void. A pending order past `expires_at` is always shown as `expired`, even before the sweeper has recorded it.

- `POST /api/events/{eventId}/orders` (bearer, header `Idempotency-Key`) `{items: [{ticket_type_id, quantity}]}` → `201 {order, tickets}`. Errors, in order:
  - 404: the event is not published.
  - 400 `validation_error`: a missing or invalid key (1–255 printable ASCII characters), a bad item shape, or a ticket type that isn't in this event.
  - 400 `max_per_order_exceeded`: the lines for one ticket type are summed first.
  - 409 `idempotency_conflict`: the same key was used with a different event or body.
  - 409 `sales_closed`: before `sales_start`, from `sales_end` on, or once the event has started.
  - 409 `sold_out`: any line can't be filled, so nothing is held.

  A pending order holds stock for `ORDER_HOLD_SECONDS` and has `tickets: []`. A zero-total order is created `paid`, with tickets and no ledger entry. Replaying the same key with the same body (line order and splitting don't matter) returns the stored response (the same JSON; key order may differ, since it is stored as `jsonb`). A failed request doesn't use up its key. Keys are per user and are remembered for 48 h.

- `POST /api/orders/{orderId}/pay` (buyer) `{card_number}` → `200 {order, tickets}`. Errors, in order:
  - 404: the caller can't see the order (not the buyer, and not an org member who can see its event).
  - 403: the caller is an org member but not the buyer.
  - 400 `invalid_card`: any number other than the two test cards.
  - 409 `invalid_order_state`: the order is not pending, or is past `expires_at`.
  - 402 `payment_declined` (`4000000000000002`): the order stays pending.

  `4242424242424242` pays the order, stores `card_last4`, issues one ticket per unit and writes one `payment` ledger entry.

- `POST /api/orders/{orderId}/cancel` (buyer) → `200 {order}`. It releases the hold immediately. 403 and 404 work as for pay. A non-pending or expired order → 409 `invalid_order_state`.
- `GET /api/orders/{orderId}` (buyer, or owner or staff of the event's org who can see the event) → `200 {order, tickets}`. Anyone else → 404.
- `GET /api/me/orders`, `GET /api/me/tickets` (tickets whose `holder_email` matches the caller's email, ignoring case), and `GET /api/orgs/{orgId}/orders` (owner or staff; only orders of events the caller can see) → `200 {items, next_cursor}`, oldest first. Each `GET /api/me/orders` item is an `order` plus `tickets` (every ticket of the order; `code` left out for tickets someone else now holds, R241, D40). `GET /api/orgs/{orgId}/orders` items are plain `order` objects.
- Ticket `code` is 32 random bytes in base64url. `holder_email` and `holder_name` are the buyer's.

## Refunds (F8: R104–R111)

- `POST /api/orgs/{orgId}/orders/{orderId}/refunds` (owner, or a lead of the order's event: F19, R183) with header `Idempotency-Key` and body `{ticket_ids: [uuid, ...]}` → `201 {refund: {id, order_id, ticket_ids, amount_cents, created_at}, order}`.
  - Precedence: 401 → 404 (not a member, or the order isn't in this org, or the caller can't see the order's event, R176) → 403 (neither the owner nor a lead of the order's event, D27) → 400 (key, body: empty, duplicate or non-uuid ids) → 409 `invalid_order_state` (order not `paid`/`partially_refunded`) → 400 (a ticket not in this order) → 409 `already_refunded` → 409 `ticket_checked_in`. On any failure nothing is refunded.
  - Each ticket pays back `price_paid_cents + tax_cents`; fees are not refunded (R212). The amount is the sum of the tickets' `refunded_cents` (R214). The tickets become `void`, their units go back on sale, one `refund` ledger entry is written, and the order becomes `refunded` (all tickets void) or `partially_refunded`.
  - Idempotent like order creation: keys per user and operation, fingerprint = path + sorted ticket ids; a completed same-key request replays verbatim, a different body → 409 `idempotency_conflict`.
  - Fires `order.refunded` (F11) in the same transaction.

## Check-in (F10: R124–R126; built early with F8)

- `POST /api/orgs/{orgId}/events/{eventId}/check-in` (owner, staff) `{code}` → `200 {ticket}` with status `checked_in` and `checked_in_at`. Second check-in → 409 `already_checked_in`; void ticket → 409 `ticket_void`; unknown code, another event's ticket, or an event hidden from the caller (R176) → 404. The ticket row lock serialises concurrent scans and a refund racing a check-in.

## Overload

- A request that can't get a database connection within `DB_POOL_WAIT_MS` (default 3000), or a statement past `DB_STATEMENT_TIMEOUT_MS` (default 10000), returns `503 {"error": {"code": "service_unavailable", ...}}` with `Retry-After: 1` (D21). The pool size is `DB_POOL_MAX` (default 20).

## Ledger (F8: R112–R115)

- `GET /api/orgs/{orgId}/ledger` (owner, or a team lead; staff who lead no team → 403) → `200 {items, next_cursor, summary: {gross_cents, refunded_cents, net_cents, fees_cents, tax_cents}}`. Each item is `{id, org_id, order_id, type, amount_cents, created_at}`. For an owner, items and `summary` cover the whole org, whatever page is returned, even if the owner also leads a team. For a lead (not owner, F19: R184, D27), items and all five summary totals cover only entries of events they lead now (team in the subtree of a team where they are `lead`; events with no team are never led); a lead whose teams have no events gets an empty list and a zero summary. A `payment` entry is the order's `total_cents` (fees and tax included). `fees_cents` and `tax_cents` (R215) are the fees and tax charged and not refunded: a refund returns the tax but keeps the fee; an event cancellation returns both.

## Webhooks (F11: R140–R153; delta-1 R185, R186)

- `POST /api/orgs/{orgId}/webhooks` (owner, or a team lead) `{url, events}` → `201 {webhook, secret}`. `webhook` is `{id, url, events, created_at}`; the secret (64 hex chars) appears only here, never in lists or logs.
  - `url`: 1–2,048 chars, `http` or `https`, no credentials in the URL (R151). Rejected with 400 if the host is a blocked IP literal, `localhost`/`*.localhost`, `metadata.google.internal`, or resolves to any address in a blocked range (R152; ranges in SPEC §4 "Blocked ranges"). A host that doesn't resolve (or doesn't answer within 2 s) is accepted. Hosts in `WEBHOOK_ALLOWED_HOSTS` skip the range checks, matched exactly and ignoring case (R153).
  - `events`: 1+ distinct values from `order.paid`, `order.refunded`, `ticket.checked_in`, `waitlist.promoted`, `event.cancelled`, `ticket.transferred` (R144, R240); unknown or duplicate → 400.
  - Scope is fixed at creation (D28): an owner's webhook is org-wide (also when the owner leads a team); a non-owner lead's webhook is lead-scoped.
- `GET /api/orgs/{orgId}/webhooks` → `200 {items: [webhook], next_cursor}`, oldest first. Owners see every webhook of the org; a lead sees only their own (R185).
- `DELETE /api/orgs/{orgId}/webhooks/{webhookId}` → `204`. Pending retries are dropped. A lead deleting another lead's or an owner's webhook → 404.
- `GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries` → `200 {items, next_cursor}`, one item per HTTP attempt, oldest first: `{id, webhook_id, event_id, type, attempt, status_code, created_at}`. `status_code` is null when there was no response (timeout, connection error, blocked address).
- Access on all four: 401 → 404 (not a member; another org's webhook; a lead's view of a webhook they don't own) → 403 (staff who lead no team) → 400.

### Delivery

- Body: `{id, type, created_at, data}` as JSON. `id` is the same on every retry (R145). Headers: `Content-Type: application/json`, `X-Gatehouse-Timestamp` (Unix seconds), `X-Gatehouse-Signature: sha256=<hex HMAC-SHA256 of "timestamp.raw_body", keyed with the secret>` (R147).
- `data` (R146): `order.paid` → `{order}`; `order.refunded` → `{order, refund}` (the order view has no ticket codes; `refund` is the refund object); `ticket.checked_in` → `{ticket}` without `code`. `order.paid` fires on card payment and on free orders (paid at creation). `waitlist.promoted` → `{order, ticket_type_id, user_id}` (a free promotion also fires `order.paid`); `event.cancelled` → `{event}`; `ticket.transferred` (F23, `{ticket, from_email, to_email}`) fires once transfers are built.
- Success is any 2xx. A redirect (never followed), another status, no response within 5 s, or a blocked/unresolvable host is a failure (R149). Retries wait `WEBHOOK_RETRY_BASE_SECONDS × 2^(n−1)` after attempt n (default base 2 s); 5 attempts in total.
- Routing: webhooks of the event's org subscribed to the type. A lead-scoped webhook gets the event only if its creator leads the event's team (or an ancestor) when the action happens (R185); after losing the lead role it receives nothing (R186).
- Delivery runs in a background worker; a slow or failing receiver never slows or fails the triggering request (R148).

## Waitlist (F9: R97, R116–R123)

- `POST /api/events/{eventId}/ticket-types/{ttId}/waitlist` (bearer) → `201 {position}`. Errors in order: 404 (unknown or unpublished event, ticket type not in it) → 409 `sales_closed` (event started) → 409 `already_on_waitlist` → 409 `not_sold_out` (`remaining` > 0). Joins on one ticket type are serialised on its row lock, so concurrent joins get dense positions and a user's duplicate joins get one 201.
- `DELETE .../waitlist` → `204`; not on the list → 404. `GET .../waitlist/me` → `200 {position}`; not on the list → 404. Positions start at 1 and are computed, so everyone behind moves up when someone leaves or is promoted.
- Promotion (R120–R123): whenever units are released (order cancel, expiry by the sweeper or at the next inventory write, refund), the same transaction gives each free unit to the first person in line: a `pending` 1-ticket order held for `ORDER_HOLD_SECONDS`, priced at promotion time with no promo code; if its total is 0 it is `paid` with its ticket instead (R121). They leave the list, and `waitlist.promoted` fires. A promoted order that expires or is cancelled promotes the next person. Released units reach public sale only when the list is empty. No promotion once the event has started or is cancelled (cancelling clears the list).

## Promo codes (F21, delta-2: R188–R202, R206, R244)

- `POST /api/orgs/{orgId}/events/{eventId}/promo-codes` (owner, staff who can see the event; hidden → 404) `{code, discount_type, discount_value, max_redemptions?, ticket_type_ids?, starts_at?, ends_at?, active?}` → `201 {promo_code}`. `discount_value` is 1–100 for `percent` and 1–2,147,483,647 cents for `amount`.
  - `code` 4–32 letters, digits, hyphens; stored and returned in upper case; unique per event ignoring case → 409 `promo_code_taken`. `discount_type` `percent` (value 1–100) or `amount` (value ≥ 1 cents). `max_redemptions` ≥ 1 or null (unlimited). `ticket_type_ids`: this event's ticket types (another event's → 400); empty or omitted = all. `starts_at`/`ends_at` UTC; `ends_at` after `starts_at`. `active` defaults to true. Cancelled event → 409 `event_cancelled`.
  - `promo_code` is `{id, event_id, code, discount_type, discount_value, max_redemptions, ticket_type_ids, starts_at, ends_at, active, redemptions, created_at}`.
- `GET .../promo-codes` → `200 {items, next_cursor}`, oldest first.
- `PATCH .../promo-codes/{promoId}` `{max_redemptions?, ends_at?, active?}` (at least one; any other field → 400) → `200 {promo_code}`. Precedence: 404 → 400 → 409 `event_cancelled` → 409 `max_redemptions_below_used`. Codes can't be deleted.
- Using a code: `POST /api/events/{eventId}/orders` accepts `promo_code` (one per order, matched ignoring case). Unknown, inactive, outside its window, or not applying to any line → 400 `invalid_promo_code` (one message). Then, after `idempotency_conflict` and `sales_closed`: 409 `promo_code_already_used` (the user has a pending or paid order with it), 409 `promo_code_exhausted` (at `max_redemptions`), then `sold_out`.
  - Discount per eligible ticket: `floor(price × value / 100)` (percent) or `min(value, price)` (amount); fees are never discounted; tax is on the discounted price plus fee. The order shows `promo_code` and `discount_cents`; a result of 0 is paid at once and still counts.
  - Each order with a code is one redemption from creation. Expiry or cancelling unpaid (also by an event cancel) releases it; refunds never do. The code is part of the idempotency fingerprint; a replay never redeems again. Waitlist promotions never use codes.

## Ticket transfers (F23, delta-2: R231–R243)

| Method | Path | Who | Success |
| --- | --- | --- | --- |
| GET | `/api/tickets/{ticketId}` | current holder | `200 {ticket}` (with `code`) |
| POST | `/api/tickets/{ticketId}/transfer` | current holder | `200 {ticket}` (no `code`) |

- The current holder is the caller whose email matches `holder_email`, ignoring case. Anyone else, unknown or malformed ids included, gets 404, and so does the buyer once the ticket has moved on.
- Body: `{to_email}`, a valid email different from the holder's (ignoring case), else 400 `validation_error`. The recipient needs no account; `holder_name` becomes `null` (D36: no account lookup, so a transfer can't reveal whether an email has an account).
- Errors in order: 404 → 400 → 409 `ticket_void` → `ticket_checked_in` → `transfer_closed` (event not published, or it has started) → `transfer_limit_reached` (already 3 transfers).
- A transfer sets `holder_email`, issues a new `code` (the old one checks in as 404), and adds 1 to `transfer_count`. `id`, order, seat and prices stay the same. It fires `ticket.transferred` with `{ticket (no code), from_email, to_email}`.
- Who sees `code`: the current holder (`GET /api/tickets/{id}`, `GET /api/me/tickets`) and org owners/staff who can see the event. `GET /api/orders/{orderId}` shows the buyer every ticket of the order, without `code` for tickets someone else holds. Tickets now carry `transfer_count` and `seat` (`null` until seated types exist, F22).

## Cover images (F14: R136–R139)

- `PUT /api/orgs/{orgId}/events/{eventId}/cover` (owner, staff who can see the event; hidden → 404), `multipart/form-data` with one `file` part → `200 {cover_url}`.
  - The type comes from the file's first bytes (PNG `89 50 4E 47 0D 0A 1A 0A`, JPEG `FF D8 FF`), never from the filename or the part's `Content-Type`. Anything else → 400 `unsupported_media_type`. No `file` part → 400 `validation_error`.
  - Over 5,242,880 bytes → 413 `payload_too_large`. Cancelled event → 409 `event_cancelled`. Order: 401 → 404 → 400/413 → 409.
  - A new upload replaces the old cover in place; `cover_url` stays `/api/events/{eventId}/cover`.
- `GET /api/events/{eventId}/cover` (public) → `200` with the stored bytes and `Content-Type: image/png` or `image/jpeg` (`X-Content-Type-Options: nosniff`, `Cache-Control: no-cache`). 404 when the event isn't published or has no cover.
- `cover_url` on every event object is `null` until the first upload (R139).

## Attendees (F10: R127, R128)

- `GET /api/orgs/{orgId}/events/{eventId}/attendees` (owner, staff who can see the event; hidden → 404) → `200 {items, next_cursor}`: every ticket of the event in every status, oldest first, as `ticket` objects with the current holder and `code`. `?q=` (≤ 200 chars) matches a case-insensitive substring of `holder_name` or `holder_email`; `%`, `_` and `\` match literally. `limit`/`cursor` as everywhere (R14); a cursor only works with the same event and `q`.

## CSV import and export (F13: R129–R135)

- `POST /api/orgs/{orgId}/events/{eventId}/attendees/import` (owner, staff who can see the event; hidden → 404), `multipart/form-data` with one `file` part → `200 {imported, errors: [{row, reason}]}`.
  - UTF-8 (a leading BOM is ignored). The header row must be exactly `email`, `name`, `ticket_type` (any order, case-insensitive, trimmed). No `file` part, malformed multipart, not UTF-8, an unclosed quote or a bad header → 400 `validation_error`.
  - Over 1,048,576 bytes, then over 1,000 data rows → 413 `payload_too_large` (before any row is checked). Cancelled event → 409 `event_cancelled`; draft events are allowed.
  - Each row is checked on its own; a bad row is skipped and reported with `row` counting data rows from 1: wrong column count, a control character (NUL included), invalid email, empty or over-200-character name, unknown `ticket_type` (exact, case-sensitive name of this event), or a name shared by several types (`ambiguous ticket_type`).
  - Valid rows issue complimentary tickets: no order, price, fee and tax 0, no ledger entry, counted in `sold_count`. If they need more than `remaining` of any type, the whole import is 409 `sold_out` and nothing is created (checked under the ticket-type locks, after releasing expired holds).
- `GET /api/orgs/{orgId}/events/{eventId}/attendees.csv` (owner, staff who can see the event) → `200 text/csv; charset=utf-8`, `Content-Disposition: attachment`. Columns `ticket_id,email,name,ticket_type,seat,status,checked_in_at`; every ticket in every status, oldest first; the current holder; `seat` empty until seated types exist (F22); `checked_in_at` empty when null. RFC 4180 quoting, CRLF line ends, and any cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'` (R135).
- Both multipart routes (this and covers) turn busboy parse errors into 400 instead of 500 (`src/http/multipart.ts`).

## Reserved seats (F22, delta-2: R217–R230)

- Ticket type create takes `seats` (1–5,000 labels of 1–10 letters, digits, hyphens; unique ignoring case) instead of `quantity`; both or neither → 400. `quantity` is the number of seats; responses include `seated`. `PATCH` with `seats`, or with `quantity` on a seated type → 400; other fields change as usual.
- `GET /api/events/{eventId}/ticket-types/{ttId}/seats` (public, published events; a type of another event or an unseated type → 404) → `200 {items: [{label, status}], next_cursor}` in creation order. `status` is `available`, `held` (unexpired pending order) or `sold`; a seat held by an expired order reads `available`.
- Order lines for a seated type send `seats: [...]` (matched ignoring case) instead of `quantity`; `quantity` for a seated type, `seats` for an unseated one, an unknown label, or a label repeated across lines → 400 `validation_error`. `max_per_order` counts seats. Any seat not available → 409 `seat_unavailable` (after promo checks, before `sold_out`), nothing held. Seat order doesn't change the idempotency fingerprint. `items[].seats` lists the labels as created (`null` for unseated lines); tickets carry `seat`.
- Freed seats (expiry, unpaid cancel, refund, event cancel) are available again unless the waitlist takes them: a promotion on a seated type is a pending order for the first free seat. CSV import rows for a seated type are row errors; check-in, attendees and the CSV export show `seat`; transfers keep it.
