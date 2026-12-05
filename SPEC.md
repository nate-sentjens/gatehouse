# SPEC.md — Gatehouse (testable restatement)

Source: `spec/original.md` (verbatim, released 2026-12-05 10:45 ET). Where this
file and the original disagree, the original wins; fix this file.
Quotes in "double quotes" are the original's words.
Addenda: `spec/delta-1.md` (teams, R159–R187) and `spec/delta-2.md` (promo codes, fees/tax,
reserved seats, transfers, R188–R245), both verbatim; they win over the original where they change it.

---

## 1. Requirements

### Runtime contract
- **R1** The API listens on `http://localhost:8080`; "every route below is under `/api`".
- **R2** `GET /api/health` returns `200 {"status":"ok"}` once ready, "within 60 seconds of `docker compose up`". No auth.
- **R3** "Data persists across `docker compose restart`." `docker compose down -v` then `up` gives a clean state.
- **R4** Requests and responses are JSON (`application/json`) unless a route says otherwise (CSV export, cover GET, multipart uploads).
- **R5** "All money is in integer cents."
- **R6** "All timestamps in responses are UTC ISO 8601 with a `Z` suffix."
- **R7** "IDs are opaque strings. Clients must not be able to guess other resources' IDs."
- **R8** Authenticated requests send `Authorization: Bearer <token>`.
- **R9** The app reads env vars `ORDER_HOLD_SECONDS` (default `600`), `WEBHOOK_RETRY_BASE_SECONDS` (default `2`), `WEBHOOK_ALLOWED_HOSTS` (default empty), with these defaults set in `docker-compose.yml`.
- **R10** "Every non-2xx response has this body": `{"error": {"code": "<code>", "message": "<human-readable>"}}`.
- **R11** "Use exactly these codes" (table in §2.2). "Any 400 without a more specific code above is `validation_error`."
- **R12** "Never reveal that another tenant's resource exists. Cross-tenant access is always a 404, never a 403."
- **R13** "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409."
- **R14** "Every list endpoint accepts `?limit=` (default 50, max 100) and `?cursor=`, and returns `{"items": [...], "next_cursor": "..." | null}`." "A `limit` over 100 is treated as 100."
- **R15** List "Items come back oldest first."
- **R16** "A `limit` under 1, or a cursor the server didn't issue, returns 400" (`validation_error`).

### Roles and permissions
- **R17** "Any user can create an organization." "Within an org, a user has exactly one role: **owner** or **staff**." Non-members are attendees.
- **R18** ~~View org, its events (including drafts) and orders: owner yes, staff yes, attendee no (404).~~ View org, its events (including drafts) and orders: owner yes; staff yes, limited to events they can see (R175–R177); attendee no (404). (changed in delta-1)
- **R19** ~~Create, edit and publish events and ticket types: owner and staff only.~~ Create, edit and publish events and ticket types: owner and staff only; staff in teams only on events they cover (R175, R181, R182). (changed in delta-1)
- **R20** Cancel events: owner only (staff → 403 `forbidden`).
- **R21** ~~Check in tickets, view attendees, import and export CSV, upload covers: owner and staff only.~~ Check in tickets, view attendees, import and export CSV, upload covers: owner and staff only; staff in teams only on events they cover (R175, R176). (changed in delta-1)
- **R22** ~~Issue refunds, view the ledger: owner only (staff → 403).~~ Issue refunds, view the ledger: owner; a team lead too, for events they lead only (R183, R184). Other staff → 403. (changed in delta-1)
- **R23** ~~Manage members and webhooks: owner only (staff → 403).~~ Manage members: owner only (staff → 403). Manage webhooks: owner; a team lead too, for their own webhooks only (R185). Other staff → 403. (changed in delta-1)
- **R24** View published events, buy tickets, join waitlists: anyone (any authenticated user for buy/waitlist; no auth for public views).
- **R25** ~~View an order: own orders, plus (owner/staff) all orders for their org's events. Attendee: own only.~~ View an order: own orders, plus (owner/staff) all orders for their org's events that they can see (R176). Attendee: own only. (changed in delta-1)
- **R26** ~~Pay or cancel an order: own only. "Owners and staff can see orders for their org's events, so paying or cancelling one that isn't theirs is a 403. For anyone else it is a 404."~~ Pay or cancel an order: own only. Owners and staff who can see the order's event get 403 for an order that isn't theirs; staff who can't see the event, and anyone else, get 404 (R176). (changed in delta-1)
- **R27** "A member forbidden from an action in their own org gets 403 `forbidden`. A non-member gets 404 for anything inside an org."
- **R28** "There is no way to delete an event. Cancel it instead."

### Auth
- **R29** `POST /api/auth/register` `{email, password, name}` → `201 {user, token}`.
- **R30** `POST /api/auth/login` `{email, password}` → `200 {user, token}`.
- **R31** `POST /api/auth/logout` → `204`; "After logout, that token is rejected with 401."
- **R32** `GET /api/me` → `200 {user}`.
- **R33** "Passwords are 10 to 1,024 characters" (else 400 `validation_error`). Stored "only as a slow salted hash (bcrypt, scrypt or argon2)".
- **R34** "Duplicate email on register returns 409 `email_taken`. Email comparison is case-insensitive."
- **R35** "Login failure returns 401 `unauthenticated` with the same message whether the email exists or not."
- **R36** "Tokens expire after 24 hours" (expired → 401 `unauthenticated`).
- **R37** "More than 10 failed logins for one email within 60 seconds returns 429 `rate_limited` for that email until the window passes, even with the right password."
- **R38** "`user` objects never include password hashes or tokens."

### Orgs and members
- **R39** `POST /api/orgs` `{name, slug}` → `201 {org}`; "the creator becomes owner".
- **R40** "Slugs are lowercase letters, digits and hyphens, 3 to 40 characters, unique" (else 400 `validation_error`). "A duplicate returns 409 `slug_taken`."
- **R41** `GET /api/orgs` → 200 paginated list of orgs the caller belongs to, "each with the caller's `role`".
- **R42** `GET /api/orgs/{orgId}` (member) → `200 {org}`.
- **R43** `GET /api/orgs/{orgId}/members` (member) → 200 paginated list of `{user, role}`.
- **R44** `POST /api/orgs/{orgId}/members` (owner) `{email, role}` → `201 {user, role}`. "requires an existing user with that email, otherwise 404." Already a member → 409 `already_member`, "whatever the role".
- **R45** `PATCH /api/orgs/{orgId}/members/{userId}` (owner) `{role}` → `200 {user, role}`; user not a member → 404.
- **R46** ~~`DELETE /api/orgs/{orgId}/members/{userId}` (owner) → `204`; user not a member → 404.~~ `DELETE /api/orgs/{orgId}/members/{userId}` (owner) → `204`; user not a member → 404. Also removes the user from all the org's teams (R171). (changed in delta-1)
- **R47** "An org must always have at least one owner. Removing or demoting the last owner returns 409 `last_owner`, also when two owners demote each other at the same moment."

### Events
- **R48** ~~`POST /api/orgs/{orgId}/events` (owner, staff) `{title, description, timezone, starts_at_local, ends_at_local}` → `201 {event}` with status `draft`.~~ ~~`POST /api/orgs/{orgId}/events` (owner, staff) `{title, description, timezone, starts_at_local, ends_at_local, team_id?}` → `201 {event}` with status `draft` (team rules: R179–R181).~~ (changed in delta-1) `POST /api/orgs/{orgId}/events` (owner, staff) `{title, description, timezone, starts_at_local, ends_at_local, team_id?, tax_rate_bps?}` → `201 {event}` with status `draft` (team rules: R179–R181; `tax_rate_bps`: R204). (changed in delta-2)
- **R49** ~~`GET /api/orgs/{orgId}/events` (member) → 200 paginated list, all statuses.~~ `GET /api/orgs/{orgId}/events` (member) → 200 paginated list, all statuses, only events the caller can see (R177). (changed in delta-1)
- **R50** ~~`GET /api/orgs/{orgId}/events/{eventId}` (member) → `200 {event, ticket_types}`, any status.~~ `GET /api/orgs/{orgId}/events/{eventId}` (member) → `200 {event, ticket_types}`, any status; 404 if the caller can't see the event (R176). (changed in delta-1)
- **R51** ~~`PATCH /api/orgs/{orgId}/events/{eventId}` (owner, staff) — any of the create fields → `200 {event}`. "`PATCH` changes only the fields sent."~~ ~~`PATCH /api/orgs/{orgId}/events/{eventId}` (owner, staff) — any of the create fields, including `team_id` (R182) → `200 {event}`. "`PATCH` changes only the fields sent."~~ (changed in delta-1) `PATCH /api/orgs/{orgId}/events/{eventId}` (owner, staff) — any of the create fields, including `team_id` (R182) and `tax_rate_bps` (R204) → `200 {event}`. "`PATCH` changes only the fields sent." (changed in delta-2)
- **R52** `POST .../events/{eventId}/publish` (owner, staff) → `200 {event}`. Needs ≥1 ticket type, "otherwise 409 `no_ticket_types`". Already published → 200, no change.
- **R53** `POST .../events/{eventId}/cancel` (owner only) → `200 {event}` with status `cancelled`.
- **R54** "Editing, publishing or cancelling a cancelled event, or adding or editing its ticket types, returns 409 `event_cancelled`."
- **R55** `timezone` is an IANA name; "Unknown zones return 400 `validation_error`."
- **R56** `starts_at_local` / `ends_at_local` are "wall-clock times with no offset, like `2027-03-14T10:00`".
- **R57** "Responses include both the local times and `starts_at` and `ends_at` in UTC."
- **R58** A nonexistent local time (DST jump forward, e.g. `2027-03-14T02:30` in `America/Toronto`) → 400 `invalid_local_time`.
- **R59** An ambiguous local time (DST fall back) "resolves to the **earlier** occurrence".
- **R60** "`ends_at` must be after `starts_at`, otherwise 400" (`validation_error`).
- **R61** `GET /api/events` (no auth) → 200 paginated list of published events. "`?org={slug}` limits it to one org; an unknown slug gives an empty list."
- **R62** `GET /api/events/{eventId}` (no auth) → `200 {event, ticket_types}` for published events only. "Draft and cancelled events return 404 on the public routes."

### Ticket types
- **R63** ~~`POST .../events/{eventId}/ticket-types` (owner, staff) `{name, price_cents, quantity, max_per_order, sales_start, sales_end}` → `201 {ticket_type}`.~~ `POST .../events/{eventId}/ticket-types` (owner, staff) `{name, price_cents, quantity | seats, max_per_order, sales_start, sales_end, fee_cents?}` → `201 {ticket_type}` (seats: R217–R219; `fee_cents`: R203). (changed in delta-2)
- **R64** ~~`PATCH .../events/{eventId}/ticket-types/{ttId}` (owner, staff) — any create fields → `200 {ticket_type}`; changes only fields sent.~~ `PATCH .../events/{eventId}/ticket-types/{ttId}` (owner, staff) — any create fields except `seats`, including `fee_cents` → `200 {ticket_type}`; changes only fields sent. On a seated type, `seats` or `quantity` → 400 (R220). (changed in delta-2)
- **R65** "`price_cents` is an integer from 0 to 100,000,000. `quantity` is 1 to 1,000,000. `max_per_order` is 1 to 1,000 and defaults to 10."
- **R66** "`sales_start` and `sales_end` are UTC timestamps. Either can be omitted. Without `sales_end`, sales stay open until the event starts. Sales always close when the event starts."
- **R67** ~~"Ticket type responses include `remaining`: quantity minus tickets that are sold or held by pending orders."~~ "Ticket type responses include `remaining`: quantity minus tickets that are sold or held by pending orders." For seated types, `remaining` is "the number of available seats" (R221). (changed in delta-2)
- **R68** "Lowering `quantity` below the number sold plus held returns 409 `quantity_below_sold`."

### Event cancellation (cascade)
- **R69** Cancelling an event "voids every ticket that isn't already void (checked-in tickets included)".
- **R70** ~~It "refunds every one of them that was paid for (with ledger entries and `order.refunded` webhooks)".~~ It "refunds every one of them that was paid for (with ledger entries and `order.refunded` webhooks)", each ticket for `price_paid_cents + fee_cents + tax_cents` (R213). (changed in delta-2)
- **R71** It "cancels pending orders and clears the waitlist".
- **R72** "It then fires `event.cancelled`."
- **R73** "Drafts and events that have already started can be cancelled. Cancelling is permanent."

### Orders
- **R74** ~~`POST /api/events/{eventId}/orders` (authenticated) `{items: [{ticket_type_id, quantity}]}` + `Idempotency-Key` header → `201 {order, tickets}`.~~ `POST /api/events/{eventId}/orders` (authenticated) `{items: [{ticket_type_id, quantity | seats}], promo_code?}` + `Idempotency-Key` header → `201 {order, tickets}` (promo codes: R196–R202; seats: R223–R227). (changed in delta-2)
- **R75** "Orders are only allowed for published events. A draft, cancelled or unknown event returns 404."
- **R76** "Orders are all-or-nothing. If any line can't be filled, nothing is held, and the response is 409 `sold_out`."
- **R77** "A ticket type that doesn't belong to this event returns 400 `validation_error`."
- **R78** "Lines for the same ticket type are added together. If the total for a ticket type exceeds its `max_per_order`, the response is 400 `max_per_order_exceeded`."
- **R79** "Ordering outside the sales window, or after the event has started, returns 409 `sales_closed`."
- **R80** "A successful order holds its inventory for `ORDER_HOLD_SECONDS` and returns `expires_at`." Status `pending`.
- **R81** "If the order total is 0, it is created directly as `paid`, tickets are issued immediately, and no ledger entry is written."
- **R82** Never oversell a ticket type, under any concurrency ("the most expensive bug in the scoring").
- **R83** "`Idempotency-Key` is required, 1 to 255 printable ASCII characters, otherwise 400. Keys are scoped per user and remembered for at least 24 hours."
- **R84** "The same key with the same body returns the original response with the same status code, and creates nothing new. Line order and how lines are split don't make a body different."
- **R85** "The same key with a different body returns 409 `idempotency_conflict`."
- **R86** "A request that failed doesn't use up its key."
- **R87** "Concurrent requests with the same key must still produce exactly one order."

### Payments, expiry, order cancel
- **R88** `POST /api/orders/{orderId}/pay` (buyer) `{card_number}` → `200 {order, tickets}`. Card `4242424242424242` succeeds.
- **R89** Card `4000000000000002` → 402 `payment_declined`, "and the order stays `pending`".
- **R90** "Any other value returns 400 `invalid_card`."
- **R91** "Paying an order that is not `pending` returns 409 `invalid_order_state`. Paying twice must never charge twice or issue tickets twice."
- **R92** "Never store or log the full card number. Orders may store `card_last4`."
- **R93** ~~"A successful payment writes one `payment` ledger entry for the order total and issues one ticket per unit bought."~~ "A successful payment writes one `payment` ledger entry for the order total and issues one ticket per unit bought." The entry is the order's `total_cents` (R215); tickets copy the per-line price snapshot (R205). (changed in delta-2)
- **R94** "Unpaid orders past `expires_at` become `expired`, and their inventory is released."
- **R95** "Paying or cancelling after `expires_at` returns 409 `invalid_order_state`, even if the order still shows `pending` a moment later."
- **R96** `POST /api/orders/{orderId}/cancel` (buyer) → `200 {order}`. "Cancelling a pending order releases its inventory immediately. Cancelling an order that isn't `pending` returns 409 `invalid_order_state`."
- **R97** "Released inventory goes to the waitlist first."

### Order and ticket views
- **R98** ~~`GET /api/orders/{orderId}` (buyer, or owner/staff of the event's org) → `200 {order, tickets}`.~~ `GET /api/orders/{orderId}` (buyer, or owner/staff of the event's org) → `200 {order, tickets}`. The buyer sees every ticket of the order, "but without `code` for tickets someone else now holds" (R241). (changed in delta-2)
- **R99** ~~`GET /api/me/orders` → 200 paginated list of the caller's orders.~~ `GET /api/me/orders` → 200 paginated list of the caller's orders; tickets held by someone else are shown without `code` (R241). (changed in delta-2)
- **R100** `GET /api/me/tickets` → 200 paginated list of "tickets whose `holder_email` is the caller's email".
- **R101** `GET /api/orgs/{orgId}/orders` (owner, staff) → 200 paginated list of orders for the org's events.
- **R102** "Each ticket has a `code` with at least 128 bits of randomness. Codes must not be guessable or sequential."
- **R103** "A ticket's `holder_email` defaults to the buyer's email."

### Refunds
- **R104** `POST /api/orgs/{orgId}/orders/{orderId}/refunds` (owner) `{ticket_ids: [...]}` + `Idempotency-Key` header → `201 {refund, order}`.
- **R105** "Only orders that are `paid` or `partially_refunded` can be refunded. Others return 409 `invalid_order_state`."
- **R106** ~~"A refund covers specific tickets. The amount is the sum of those tickets' prices."~~ "A refund covers specific tickets." Each ticket returns `price_paid_cents + tax_cents`; "Fees are not refunded." The amount is the sum of the tickets' `refunded_cents` (R212, R214). (changed in delta-2)
- **R107** "Refunded tickets become `void`, and their inventory is released."
- **R108** "The order becomes `refunded` when all its tickets are void, otherwise `partially_refunded`."
- **R109** "A ticket from another order returns 400. A ticket that is already void returns 409 `already_refunded`. A checked-in ticket returns 409 `ticket_checked_in`. If any ticket fails, nothing is refunded."
- **R110** "Refunds are idempotent in the same way as orders: the same key never refunds twice" (R83–R87 apply).
- **R111** "Each refund writes one `refund` ledger entry and fires `order.refunded`."

### Ledger
- **R112** ~~`GET /api/orgs/{orgId}/ledger` (owner) → `200 {items, next_cursor, summary}`; "`summary` ... always covers the whole org, whatever page is returned."~~ `GET /api/orgs/{orgId}/ledger` (owner, or a team lead) → `200 {items, next_cursor, summary}`. For owners `summary` "always covers the whole org, whatever page is returned"; for a lead (not owner), items and `summary` cover only entries of events they lead (R184). (changed in delta-1)
- **R113** "Ledger entries are append-only. Nothing ever updates or deletes one."
- **R114** ~~"`summary` is `{gross_cents, refunded_cents, net_cents}`" — gross = sum of `payment` entries, refunded = sum of `refund` entries, `net_cents = gross_cents - refunded_cents`.~~ "`summary` is `{gross_cents, refunded_cents, net_cents, fees_cents, tax_cents}`" — gross = sum of `payment` entries, refunded = sum of `refund` entries, `net_cents = gross_cents - refunded_cents`; `fees_cents` and `tax_cents` are "the fees and tax that have been charged and not refunded" (R215). (changed in delta-2)
- **R115** ~~"At any moment, `gross_cents` equals the total of every order that was ever paid, whatever its status now, and `refunded_cents` equals the total price of every ticket voided by a refund or an event cancellation" (checked after concurrent buying and refunding).~~ "`gross_cents` equals the total of every order that was ever paid, and `refunded_cents` equals the sum of `refunded_cents` over every void ticket. `net_cents = gross_cents - refunded_cents` as before." (R216) (changed in delta-2)

### Waitlist
- **R116** `POST /api/events/{eventId}/ticket-types/{ttId}/waitlist` → `201 {position}`. Needs a published event that hasn't started ("otherwise 404 or 409 `sales_closed`") and `remaining` = 0 ("otherwise 409 `not_sold_out`"). "Joining twice returns 409 `already_on_waitlist`."
- **R117** "Positions start at 1 and are first come, first served. When someone leaves or is promoted, everyone behind them moves up."
- **R118** `DELETE .../waitlist` → `204`. "Leaving without being on the list returns 404."
- **R119** `GET .../waitlist/me` → `200 {position}`, "or 404 if not on the list".
- **R120** ~~On release (cancel, expiry, refund) "the first person in line automatically gets a `pending` order for 1 ticket, holding it for `ORDER_HOLD_SECONDS`. They are removed from the waitlist, and a `waitlist.promoted` webhook fires."~~ On release (cancel, expiry, refund) "the first person in line automatically gets a `pending` order for 1 ticket, holding it for `ORDER_HOLD_SECONDS`. They are removed from the waitlist, and a `waitlist.promoted` webhook fires." For a seated type, "A freed seat goes to the first person in line, as a `pending` order for that seat" (R228). No promo code (R202). (changed in delta-2)
- **R121** "If the ticket type's price is 0, the order is `paid` instead, as for any free order."
- **R122** "Each released unit promotes one person. If a promoted order expires or is cancelled, the next person in line is promoted."
- **R123** "Released inventory goes back on public sale only when the waitlist is empty."

### Check-in and attendees
- **R124** ~~`POST /api/orgs/{orgId}/events/{eventId}/check-in` (owner, staff) `{code}` → `200 {ticket}`; ticket becomes `checked_in` "with a `checked_in_at` timestamp".~~ `POST /api/orgs/{orgId}/events/{eventId}/check-in` (owner, staff) `{code}` → `200 {ticket}` (with `seat`, R230); ticket becomes `checked_in` "with a `checked_in_at` timestamp". An old code after a transfer is unknown → 404 (R238). (changed in delta-2)
- **R125** "A second check-in returns 409 `already_checked_in`. If two scanners submit the same code at the same moment, exactly one gets 200."
- **R126** "A void ticket returns 409 `ticket_void`. An unknown code, or a ticket for a different event, returns 404."
- **R127** ~~`GET .../events/{eventId}/attendees` (owner, staff) → 200 paginated list of tickets with holder and status.~~ `GET .../events/{eventId}/attendees` (owner, staff) → 200 paginated list of tickets with the current holder, status and `seat` (R230, R241). (changed in delta-2)
- **R128** "`?q=` matches a case-insensitive substring of the holder's name or email. `%` and `_` are matched literally."

### CSV import / export
- **R129** ~~`POST .../events/{eventId}/attendees/import` (owner, staff), `multipart/form-data` with a `file` field → `200 {imported, errors}`. "Columns are `email`, `name`, `ticket_type`, with a header row. `ticket_type` is a ticket type name for this event. The file is UTF-8."~~ `POST .../events/{eventId}/attendees/import` (owner, staff), `multipart/form-data` with a `file` field → `200 {imported, errors}`. "Columns are `email`, `name`, `ticket_type`, with a header row. `ticket_type` is a ticket type name for this event. The file is UTF-8." Rows for a seated ticket type are invalid and reported in `errors` (R229). (changed in delta-2)
- **R130** ~~"Each valid row issues one complimentary ticket (price 0, no order, no ledger entry) with that holder."~~ "Each valid row issues one complimentary ticket (price 0, no order, no ledger entry) with that holder." Price, fee and tax are all 0 (R211). (changed in delta-2)
- **R131** "Invalid rows are skipped and reported as `errors: [{row, reason}]`, where `row` counts data rows from 1. Valid rows are still imported."
- **R132** "If the valid rows need more tickets than `remaining` for any ticket type, the whole import is rejected with 409 `sold_out` and nothing is created."
- **R133** "A file over 1 MB (1,048,576 bytes) or with more than 1,000 data rows returns 413 `payload_too_large`."
- **R134** ~~`GET .../events/{eventId}/attendees.csv` (owner, staff) → `200 text/csv`, columns `ticket_id`, `email`, `name`, `ticket_type`, `status`, `checked_in_at`, "with every ticket of the event in every status".~~ `GET .../events/{eventId}/attendees.csv` (owner, staff) → `200 text/csv`, columns `ticket_id`, `email`, `name`, `ticket_type`, `seat`, `status`, `checked_in_at`, "with every ticket of the event in every status" (R230); `email`/`name` are the current holder (R241). (changed in delta-2)
- **R135** "The file must be safe to open in Excel or Google Sheets, whatever attendees typed as their name" (CSV/formula injection).

### Cover images
- **R136** `PUT .../events/{eventId}/cover` (owner, staff), `multipart/form-data` with `file` → `200 {cover_url}`. "PNG and JPEG only, detected from the file contents, not the filename or `Content-Type`. Anything else returns 400 `unsupported_media_type`."
- **R137** "A file over 5 MB (5,242,880 bytes) returns 413 `payload_too_large`."
- **R138** `GET /api/events/{eventId}/cover` (anyone, published events) → 200 image bytes, "Served with the correct `Content-Type`. A new upload replaces the old one."
- **R139** "Event objects include `cover_url`, which is null when there is no cover."

### Webhooks
- **R140** ~~`POST /api/orgs/{orgId}/webhooks` (owner) `{url, events: [...]}` → `201 {webhook, secret}`. "The secret is shown only here."~~ `POST /api/orgs/{orgId}/webhooks` (owner, or a team lead) `{url, events: [...]}` → `201 {webhook, secret}`. "The secret is shown only here." A lead's webhook is scoped to that lead (R185). (changed in delta-1)
- **R141** ~~`GET /api/orgs/{orgId}/webhooks` (owner) → 200 paginated list, without secrets.~~ `GET /api/orgs/{orgId}/webhooks` (owner, or a team lead) → 200 paginated list, without secrets. A lead (not owner) sees only their own webhooks (R185). (changed in delta-1)
- **R142** ~~`DELETE /api/orgs/{orgId}/webhooks/{webhookId}` (owner) → `204`.~~ `DELETE /api/orgs/{orgId}/webhooks/{webhookId}` (owner, or the lead who owns it) → `204`. Another lead's webhook → 404 (R185). (changed in delta-1)
- **R143** ~~`GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries` (owner) → 200 paginated list of attempts, "each with `status_code` (null if there was no response) and `created_at`".~~ `GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries` (owner, or the lead who owns it) → 200 paginated list of attempts, "each with `status_code` (null if there was no response) and `created_at`". (changed in delta-1)
- **R144** ~~Event types: `order.paid`, `order.refunded`, `ticket.checked_in`, `waitlist.promoted`, `event.cancelled`.~~ Event types: `order.paid`, `order.refunded`, `ticket.checked_in`, `waitlist.promoted`, `event.cancelled`, `ticket.transferred` (R240). (changed in delta-2)
- **R145** "Delivered as `POST` with a JSON body: `{"id", "type", "created_at", "data"}`. `id` is unique per event and is the same on every retry."
- **R146** "`data` holds the objects the API returns for that resource, such as `{"order": {...}}`. Ticket codes are never sent in webhooks."
- **R147** Headers `X-Gatehouse-Timestamp` (Unix seconds) and `X-Gatehouse-Signature: sha256=<hex>`, hex = HMAC-SHA256 of `timestamp + "." + raw_body` keyed with the webhook secret.
- **R148** "Delivery is asynchronous. It must never slow down or fail the API request that triggered it."
- **R149** "Any non-2xx response, a redirect, or no response within 5 seconds is a failure. Redirects are never followed. Retry up to 5 attempts in total, waiting `WEBHOOK_RETRY_BASE_SECONDS × 2^(attempt − 1)` after each failed attempt."
- **R150** "Every triggering action produces exactly one logical delivery per subscribed webhook, even under concurrency and across a restart of the app."
- **R151** "Only `http` and `https` URLs are accepted."
- **R152** "URLs whose host resolves to any loopback, private, link-local or cloud metadata address are rejected with 400, both when registering and at delivery time."
- **R153** "The one exception is hostnames listed in `WEBHOOK_ALLOWED_HOSTS`, matched exactly and ignoring case."

### Teams (delta-1)
Source: `spec/delta-1.md` (verbatim). Everything above still applies unless changed here.
- **R159** (delta-1) `POST /api/orgs/{orgId}/teams` `{name, parent_team_id?}` → `201 {team}`. "Only org owners can create root teams (no `parent_team_id`). The lead of a team, or of any of its ancestors, can create child teams under it." Anyone else in the org → 403.
- **R160** (delta-1) `GET /api/orgs/{orgId}/teams` (any member) → 200 paginated list of teams, "each with `id`, `name` and `parent_team_id`".
- **R161** (delta-1) `PATCH /api/orgs/{orgId}/teams/{teamId}` (owner) `{name, parent_team_id}` ("either, or both") → `200 {team}`.
- **R162** (delta-1) `DELETE /api/orgs/{orgId}/teams/{teamId}` (owner) → `204`. "Deleting a team with child teams or events returns 409 `team_not_empty`." "Deleting a team removes its memberships."
- **R163** (delta-1) "A root team is level 1. Teams nest up to 5 levels deep. Creating or moving a team so that any team would be deeper returns 400 `team_too_deep`."
- **R164** (delta-1) "Setting a parent that is the team itself or one of its descendants returns 400 `team_cycle`."
- **R165** (delta-1) "Teams of other orgs are 404" (as `{teamId}` or `parent_team_id`). "Staff without the right to manage a team get 403."
- **R166** (delta-1) `GET /api/orgs/{orgId}/teams/{teamId}/members` (any member) → 200 paginated list of `{user, role}`.
- **R167** (delta-1) `POST /api/orgs/{orgId}/teams/{teamId}/members` `{user_id, role}` (`lead`|`member`) → `201 {team_id, user, role}`. "Org owners can add and remove team members anywhere. A lead can add and remove members and leads in any team in their subtree." "A user must already be an org member to join a team. Otherwise 404."
- **R168** (delta-1) "a lead can only add users who are already in a team of that subtree. Only an org owner can add a user to their first team, or remove a user from their last team. A lead who tries either gets 403. This applies to leads removing themselves too."
- **R169** (delta-1) "A user can belong to several teams, with one role in each. Adding someone already in that team returns 409 `already_member`, whatever the role."
- **R170** (delta-1) `DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}` (owner; lead per R167, R168) → `204`. "Removing someone who isn't in it returns 404."
- **R171** (delta-1) "Removing a user from the org removes them from all its teams."

### Team-scoped event access (delta-1)
- **R172** (delta-1) Definitions: a team's **subtree** is "the team itself plus all of its descendants". A user **covers** an event "if the event has no team, or if its team is in the subtree of any team the user belongs to". A user **leads** an event "if its team is in the subtree of a team where they are `lead`. Nobody leads an event that has no team."
- **R173** (delta-1) "Org owners keep full access to everything, as before. Owners can also belong to teams, which changes nothing for them."
- **R174** (delta-1) "Org staff who belong to **no** team keep their current access to every event in the org." "A team `member` has the same event access as org staff, limited by rule 4." "When a staff member leaves their last team, rule 3 applies again."
- **R175** (delta-1) "Org staff who belong to **at least one** team can only see and manage events they cover." "Access never flows up or sideways. A member of `Toronto > Music` cannot see events owned by `Toronto` or `Toronto > Sports`."
- **R176** (delta-1) "Events a staff member can't see are 404 for them, not 403, on every route that takes an event or something inside it (orders, tickets, check-in, attendees, CSV, covers)."
- **R177** (delta-1) "Event lists, attendee lists, order lists, the ledger and CSV exports are all filtered by the same rule."
- **R178** (delta-1) "Public routes, and buyers' access to their own orders and tickets, are not affected by teams."
- **R179** (delta-1) "Events gain an optional `team_id`, settable on create and update, and returned on every event object. A null `team_id` means the event belongs to no team."
- **R180** (delta-1) "`team_id` must be a team of the same org, otherwise 404."
- **R181** (delta-1) "On create, staff in teams can set `team_id` to no team or to any team whose events they would cover. Staff in no team can set any team of the org."
- **R182** (delta-1) "Changing an existing event's `team_id` needs one of these: the org owner role, or leading the event's current team **and** the new team. Leads can't move an event to no team. Anyone else gets 403 if they can see the event."

### Team leads (delta-1)
- **R183** (delta-1) "A lead can refund orders for events they lead, using the existing refunds route."
- **R184** (delta-1) "A lead can view the ledger. It only contains entries for events they lead, and `summary` covers the same entries."
- **R185** (delta-1) "A lead can create, list and delete webhooks, using the existing webhook routes. A lead's webhook belongs to that lead: it only receives events for events the lead leads when the event fires, and the lead only sees and deletes their own webhooks. Webhooks created by an org owner receive everything, as before."
- **R186** (delta-1) "A lead whose team membership is removed keeps their webhooks, which receive nothing until they lead events again."
- **R187** (delta-1) New error codes: 400 `team_too_deep`, `team_cycle`; 409 `team_not_empty`, `already_member` (§2.2).

### Promo codes (delta-2)
Source: `spec/delta-2.md` (verbatim). The original spec and Addendum A still apply unless changed here.
- **R188** (delta-2) `POST /api/orgs/{orgId}/events/{eventId}/promo-codes` (owner, staff) `{code, discount_type, discount_value, max_redemptions?, ticket_type_ids?, starts_at?, ends_at?, active?}` → `201 {promo_code}`. "Responses also include `id`, `redemptions` (the current count, see below) and `created_at`."
- **R189** (delta-2) `GET /api/orgs/{orgId}/events/{eventId}/promo-codes` (owner, staff) → 200 paginated list of promo codes.
- **R190** (delta-2) `PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}` (owner, staff) `{max_redemptions, ends_at, active}` (any of them) → `200 {promo_code}`. "Only `max_redemptions`, `ends_at` and `active` can change. Any other field returns 400." "Promo codes can't be deleted."
- **R191** (delta-2) `code`: "Required. 4 to 32 characters: letters, digits and hyphens. Matched without regard to case, and returned in upper case. Unique within the event, otherwise 409 `promo_code_taken`."
- **R192** (delta-2) `discount_type` "Required. `percent` or `amount`." `discount_value` "Required integer. 1 to 100 for `percent`, at least 1 (cents) for `amount`."
- **R193** (delta-2) `max_redemptions` "Optional integer of at least 1. Null means unlimited." `ticket_type_ids` "Optional list of this event's ticket types. The code only discounts those. Omitted or empty means every ticket type of the event. Another event's ticket type returns 400."
- **R194** (delta-2) `starts_at`, `ends_at` "Optional UTC timestamps. The code only works between them. `ends_at` must be after `starts_at`." `active` "Defaults to `true`. An inactive code doesn't work."
- **R195** (delta-2) "Lowering `max_redemptions` below the current `redemptions` returns 409 `max_redemptions_below_used`."
- **R196** (delta-2) Order create "accepts an optional `promo_code` in the body. One code per order." "A code that doesn't exist for this event, is inactive, is outside its time window, or doesn't apply to any ticket type in the order returns 400 `invalid_promo_code`. All four cases use the same message."
- **R197** (delta-2) "A code that has reached `max_redemptions` returns 409 `promo_code_exhausted`."
- **R198** (delta-2) "Each user can redeem a given code only once. A second order by the same user with the same code returns 409 `promo_code_already_used`, as long as their first order is `pending` or was paid."
- **R199** (delta-2) "Each order with a code counts as one redemption, however many tickets it has. The redemption counts from the moment the order is created." "If the order expires or is cancelled before it is paid, the redemption is released: the count goes down by one, and the user can use the code again. Refunds never release a redemption."
- **R200** (delta-2) "`max_redemptions` must never be exceeded, and a user must never redeem a code twice, even when many orders with the same code arrive at once."
- **R201** (delta-2) "The promo code is part of the body for idempotency. The same key with a different code, or with a code where there was none, returns 409 `idempotency_conflict`. A replay doesn't count as another redemption."
- **R202** (delta-2) "Waitlist promotions never use promo codes."

### Fees and tax (delta-2)
- **R203** (delta-2) Ticket type `fee_cents`: "Service fee per ticket. Integer from 0 to 100,000,000. Defaults to 0. Settable on create and `PATCH`."
- **R204** (delta-2) Event `tax_rate_bps`: "Tax rate in basis points (1 bp = 0.01%, so 1,300 is 13%). Integer from 0 to 2,500. Defaults to 0. Settable on create and `PATCH`."
- **R205** (delta-2) "Each ticket is priced when its order is created, and stores these values, which never change afterwards": `price_paid_cents` ("The ticket type's `price_cents`, minus any promo discount"), `fee_cents` ("Promo codes never discount fees"), `tax_cents` ("`(price_paid_cents + fee_cents) × tax_rate_bps / 10,000`, rounded to the nearest cent, with halves rounded up").
- **R206** (delta-2) "A promo discount per ticket is `floor(price_cents × discount_value / 100)` for `percent`, and `min(discount_value, price_cents)` for `amount`. It only applies to tickets of eligible ticket types."
- **R207** (delta-2) "Orders return `subtotal_cents` (ticket prices before discount), `discount_cents`, `fees_cents`, `tax_cents` and `total_cents`, where `total_cents = subtotal_cents - discount_cents + fees_cents + tax_cents`. Each is the sum over the order's tickets."
- **R208** (delta-2) "An order is free only when its `total_cents` is 0. A ticket with price 0 but a fee is not free."
- **R209** (delta-2) "Changing a ticket type's price or fee, or an event's tax rate, never changes orders that already exist."
- **R210** (delta-2) "Public ticket type responses include `fee_cents`, and public event responses include `tax_rate_bps`."
- **R211** (delta-2) "Tickets issued by CSV import cost nothing: price, fee and tax are all 0."
- **R212** (delta-2) "A refund returns each ticket's `price_paid_cents + tax_cents`. **Fees are not refunded.**"
- **R213** (delta-2) "**Cancelling an event** refunds everything paid, fees included: `price_paid_cents + fee_cents + tax_cents` for each ticket."
- **R214** (delta-2) "Each void ticket records `refunded_cents`, the amount paid back for it." "A refund's `amount_cents` is the sum of its tickets' `refunded_cents`."
- **R215** (delta-2) "A `payment` entry is the order's `total_cents`." "`summary` gains `fees_cents` and `tax_cents`: the fees and tax that have been charged and not refunded."
- **R216** (delta-2) "`gross_cents` equals the total of every order that was ever paid, and `refunded_cents` equals the sum of `refunded_cents` over every void ticket. `net_cents = gross_cents - refunded_cents` as before."

### Reserved seats (delta-2)
- **R217** (delta-2) "A ticket type can be **seated**. Create it with `seats`: a list of 1 to 5,000 seat labels, instead of `quantity`. Its `quantity` is the number of seats."
- **R218** (delta-2) "Labels are 1 to 10 characters: letters, digits and hyphens, such as `A12` or `BAL-3`. They are unique within the ticket type, and orders match them, ignoring case. Responses use the label as it was created."
- **R219** (delta-2) "Sending both `seats` and `quantity`, or neither, returns 400."
- **R220** (delta-2) "Seats can't be changed after the ticket type is created. `PATCH` with `seats` or `quantity` on a seated ticket type returns 400."
- **R221** (delta-2) "Ticket type responses include `seated: true` or `false`. For seated types, `remaining` is the number of available seats."
- **R222** (delta-2) `GET /api/events/{eventId}/ticket-types/{ttId}/seats` (anyone, published events) → 200 paginated list of `{label, status}` "in the order they were created". "`status` is `available`, `held` (in a pending order) or `sold`. Seats freed by a refund, expiry or cancellation are `available` again, unless the waitlist takes them first."
- **R223** (delta-2) "An order line for a seated ticket type sends `seats: ["A1", "A2"]` instead of `quantity`. Its quantity is the number of seats." "Sending `quantity` for a seated type, `seats` for an unseated one, an unknown label, or the same seat twice in one order returns 400 `validation_error`."
- **R224** (delta-2) "If any requested seat isn't available, nothing is held and the response is 409 `seat_unavailable`." "`max_per_order` counts seats."
- **R225** (delta-2) "For idempotency, the order of seats in a line doesn't make a body different."
- **R226** (delta-2) "Each ticket of a seated type has a `seat` label. Tickets of unseated types have `seat: null`."
- **R227** (delta-2) "A seat is never held or sold twice. When orders asking for overlapping seats arrive at the same moment, each seat goes to at most one of them, and every request gets a normal response, never a 500 or a timeout."
- **R228** (delta-2) "**Waitlist:** works as before. A freed seat goes to the first person in line, as a `pending` order for that seat."
- **R229** (delta-2) "**CSV import:** rows for a seated ticket type are invalid and reported in `errors`."
- **R230** (delta-2) "**Check-in, attendee lists and CSV exports** show each ticket's `seat`. The export gains a `seat` column after `ticket_type`." "**Transfers:** a transferred ticket keeps its seat."

### Ticket transfers (delta-2)
- **R231** (delta-2) `POST /api/tickets/{ticketId}/transfer` (current holder) `{to_email}` → `200 {ticket}`. "The current holder is the authenticated user whose email matches the ticket's `holder_email`, ignoring case. Anyone else gets 404 on both routes, including the buyer once the ticket has been passed on."
- **R232** (delta-2) `GET /api/tickets/{ticketId}` (current holder) → `200 {ticket}`; anyone else 404.
- **R233** (delta-2) "Only a `valid` ticket can be transferred. A void ticket returns 409 `ticket_void`. A checked-in ticket returns 409 `ticket_checked_in`."
- **R234** (delta-2) "Transfers are allowed only while the event is published and hasn't started. Otherwise 409 `transfer_closed`."
- **R235** (delta-2) "`to_email` must be a valid email, and different from the current holder's email, otherwise 400. The recipient doesn't need an account."
- **R236** (delta-2) "A ticket can be transferred at most 3 times. The fourth attempt returns 409 `transfer_limit_reached`."
- **R237** (delta-2) "A transfer sets `holder_email` to `to_email`, issues a **new** `code`, and adds 1 to the ticket's `transfer_count`. The ticket keeps its `id`, its order, its seat and everything it cost."
- **R238** (delta-2) "The old code stops working at once. Checking in with it returns 404, like any unknown code."
- **R239** (delta-2) "The new holder sees the ticket in `GET /api/me/tickets`. The previous holder no longer does."
- **R240** (delta-2) "A transfer fires a `ticket.transferred` webhook. Its `data` holds the ticket without its code, plus `from_email` and `to_email`."
- **R241** (delta-2) "after a transfer only the new holder and the org's owners and staff may see the new code." "`GET /api/orders/{orderId}` and `GET /api/me/orders` still show the buyer every ticket of their order, but without `code` for tickets someone else now holds. Their `holder_email` is shown." "Attendee lists and CSV exports show the current holder."
- **R242** (delta-2) Races, "exactly one action wins, and the others fail as if it had already happened": transfer vs check-in with the old code (checked in → transfer 409 `ticket_checked_in`; or transferred → check-in 404); transfer vs refund (void → transfer 409 `ticket_void`; or transferred, then refunded); two transfers ("exactly one succeeds. The other gets 404").
- **R243** (delta-2) "Refunds still go to the order's buyer, and work as before. A transferred ticket that is refunded becomes `void` for its new holder."

### Cross-cutting (delta-2)
- **R244** (delta-2) "Team rules from Addendum A apply to every new organizer route below: staff in teams can only use them for events they cover" (promo-code routes: hidden event → 404, R176).
- **R245** (delta-2) New error codes: 400 `invalid_promo_code`; 409 `promo_code_taken`, `promo_code_exhausted`, `promo_code_already_used`, `max_redemptions_below_used`, `seat_unavailable`, `transfer_closed`, `transfer_limit_reached` (§2.2).

### Non-functional and submission
- **R154** "Under 50 concurrent clients, p95 latency stays under 500 ms on reads and order creation", on an org with 100 events, 10,000 tickets, 5,000 ledger entries: public event list and detail, order detail, org order list, attendee list, ledger, order creation; lists at default `limit`.
- **R155** "No secrets (passwords, tokens, webhook secrets, card numbers) appear in logs or API responses where they don't belong."
- **R156** "No hardcoded credentials in the repo. Config comes from environment variables in `docker-compose.yml`."
- **R157** "The app must survive malformed input (bad JSON, wrong types, huge strings, unexpected fields) with a 4xx, never a 500 or a crash."
- **R158** Submission: public repo; `docker compose up` from repo root starts everything with no other steps; `README.md` (architecture, how to run tests, known limitations), `HARNESS.md` (agent setup + harness file locations, files included), `DECISIONS.md` (judgment calls).

---

## 2. Contract

### 2.1 Endpoints

Auth column: `none` = no token needed; `auth` = any valid token; `member` = owner or staff of `{orgId}`; `owner`; `o/s` = owner or staff.
All error rows also imply: 401 `unauthenticated` for missing/invalid/expired/logged-out token on `auth`+ routes; 404 `not_found` for non-members on any `/api/orgs/{orgId}/...` route; 400 `validation_error` for malformed bodies; 413 `payload_too_large` for oversized bodies.

| R-id | Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|---|
| R2 | GET | `/api/health` | none | — | `200 {"status":"ok"}` | — |
| R29 | POST | `/api/auth/register` | none | `email` str req, `password` str req (10–1024), `name` str req | `201 {user, token}` | 400 validation_error; 409 `email_taken` |
| R30 | POST | `/api/auth/login` | none | `email` str req, `password` str req | `200 {user, token}` | 400; 401 `unauthenticated` (same message, unknown email or bad password); 429 `rate_limited` |
| R31 | POST | `/api/auth/logout` | auth | — | `204` (no body) | 401 |
| R32 | GET | `/api/me` | auth | — | `200 {user}` | 401 |
| R39 | POST | `/api/orgs` | auth | `name` str req, `slug` str req (`^[a-z0-9-]{3,40}$`) | `201 {org}`; creator = owner | 400; 409 `slug_taken` |
| R41 | GET | `/api/orgs` | auth | `limit`, `cursor` | `200 {items:[org + role], next_cursor}` | 400 (pagination) |
| R42 | GET | `/api/orgs/{orgId}` | member | — | `200 {org}` | 404 |
| R43 | GET | `/api/orgs/{orgId}/members` | member | `limit`, `cursor` | `200 {items:[{user, role}], next_cursor}` | 404 |
| R44 | POST | `/api/orgs/{orgId}/members` | owner | `email` str req, `role` `owner`\|`staff` req | `201 {user, role}` | 403 staff; 404 no such user; 400; 409 `already_member` |
| R45 | PATCH | `/api/orgs/{orgId}/members/{userId}` | owner | `role` `owner`\|`staff` req | `200 {user, role}` | 403; 404 not a member; 400; 409 `last_owner` |
| R46 | DELETE | `/api/orgs/{orgId}/members/{userId}` | owner | — | `204` | 403; 404 not a member; 409 `last_owner` |
| R48 | POST | `/api/orgs/{orgId}/events` | o/s | `title` str, `description` str, `timezone` IANA str, `starts_at_local`, `ends_at_local` (`YYYY-MM-DDTHH:MM`, no offset), `team_id` str\|null opt (delta-1), `tax_rate_bps` int 0–2500 opt (default 0, delta-2) | `201 {event}` status `draft` | 404 `team_id` not a team of the org; 403 team not covered (R181); 400 `validation_error` / `invalid_local_time` |
| R49 | GET | `/api/orgs/{orgId}/events` | member | `limit`, `cursor` | `200 {items:[event], next_cursor}` (all statuses) | 404 |
| R50 | GET | `/api/orgs/{orgId}/events/{eventId}` | member | — | `200 {event, ticket_types}` | 404 |
| R51 | PATCH | `/api/orgs/{orgId}/events/{eventId}` | o/s | any subset of create fields, incl. `team_id` (delta-1), `tax_rate_bps` (delta-2) | `200 {event}` | 404 (event hidden, R176; `team_id` not of the org); 403 move not allowed (R182); 400 `validation_error`/`invalid_local_time`; 409 `event_cancelled` |
| R52 | POST | `/api/orgs/{orgId}/events/{eventId}/publish` | o/s | — | `200 {event}` status `published` (idempotent) | 404; 409 `no_ticket_types`, `event_cancelled` |
| R53 | POST | `/api/orgs/{orgId}/events/{eventId}/cancel` | owner | — | `200 {event}` status `cancelled` | 404; 403 staff; 409 `event_cancelled` |
| R63 | POST | `/api/orgs/{orgId}/events/{eventId}/ticket-types` | o/s | `name` str req, `price_cents` int 0–100000000 req, `quantity` int 1–1000000 **or** `seats` str[] 1–5000 (labels `^[A-Za-z0-9-]{1,10}$`, unique ignoring case) — exactly one (delta-2), `max_per_order` int 1–1000 opt (default 10), `sales_start` UTC ts opt, `sales_end` UTC ts opt, `fee_cents` int 0–100000000 opt (default 0, delta-2) | `201 {ticket_type}` | 404; 400; 409 `event_cancelled` |
| R64 | PATCH | `/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}` | o/s | any subset of create fields except `seats`; `quantity` → 400 on a seated type (delta-2) | `200 {ticket_type}` | 404; 400; 409 `event_cancelled`, `quantity_below_sold` |
| R61 | GET | `/api/events` | none | `limit`, `cursor`, `org` (slug) opt | `200 {items:[event], next_cursor}` published only | 400 (pagination) |
| R62 | GET | `/api/events/{eventId}` | none | — | `200 {event, ticket_types}` | 404 draft/cancelled/unknown |
| R74 | POST | `/api/events/{eventId}/orders` | auth | header `Idempotency-Key` (1–255 printable ASCII) req; `items` array req of `{ticket_type_id` str, `quantity` int ≥1 \| `seats` str[] (delta-2)`}`; `promo_code` str opt (delta-2) | `201 {order, tickets}` | 404 event not published; 400 `validation_error`, `max_per_order_exceeded`, `invalid_promo_code`; 409 `sold_out`, `seat_unavailable`, `sales_closed`, `idempotency_conflict`, `promo_code_exhausted`, `promo_code_already_used` |
| R88 | POST | `/api/orders/{orderId}/pay` | auth (buyer) | `card_number` str req | `200 {order, tickets}` | 404 not visible; 403 org member, not buyer; 400 `invalid_card`; 402 `payment_declined`; 409 `invalid_order_state` |
| R96 | POST | `/api/orders/{orderId}/cancel` | auth (buyer) | — | `200 {order}` | 404; 403 org member, not buyer; 409 `invalid_order_state` |
| R98 | GET | `/api/orders/{orderId}` | buyer or o/s of event's org | — | `200 {order, tickets}` | 404 |
| R99 | GET | `/api/me/orders` | auth | `limit`, `cursor` | `200 {items:[order], next_cursor}` | 400 |
| R100 | GET | `/api/me/tickets` | auth | `limit`, `cursor` | `200 {items:[ticket], next_cursor}` | 400 |
| R101 | GET | `/api/orgs/{orgId}/orders` | o/s | `limit`, `cursor` | `200 {items:[order], next_cursor}` | 404 |
| R104 | POST | `/api/orgs/{orgId}/orders/{orderId}/refunds` | owner | header `Idempotency-Key` req; `ticket_ids` str[] req non-empty | `201 {refund, order}` | 404; 403 staff; 400 (ticket not in order); 409 `invalid_order_state`, `already_refunded`, `ticket_checked_in`, `idempotency_conflict` |
| R112 | GET | `/api/orgs/{orgId}/ledger` | owner, lead (delta-1) | `limit`, `cursor` | `200 {items:[ledger_entry], next_cursor, summary:{gross_cents, refunded_cents, net_cents, fees_cents, tax_cents}}` (fees/tax: delta-2); a lead sees entries of events they lead (R184) | 404; 403 staff who lead nothing |
| R116 | POST | `/api/events/{eventId}/ticket-types/{ttId}/waitlist` | auth | — | `201 {position}` | 404 unpublished/unknown; 409 `sales_closed`, `not_sold_out`, `already_on_waitlist` |
| R118 | DELETE | `/api/events/{eventId}/ticket-types/{ttId}/waitlist` | auth | — | `204` | 404 not on list |
| R119 | GET | `/api/events/{eventId}/ticket-types/{ttId}/waitlist/me` | auth | — | `200 {position}` | 404 not on list |
| R124 | POST | `/api/orgs/{orgId}/events/{eventId}/check-in` | o/s | `code` str req | `200 {ticket}` status `checked_in`, `checked_in_at` set | 404 unknown code / other event; 409 `already_checked_in`, `ticket_void` |
| R127 | GET | `/api/orgs/{orgId}/events/{eventId}/attendees` | o/s | `limit`, `cursor`, `q` opt | `200 {items:[ticket], next_cursor}` | 404 |
| R129 | POST | `/api/orgs/{orgId}/events/{eventId}/attendees/import` | o/s | `multipart/form-data`, field `file` (CSV `email,name,ticket_type`) | `200 {imported, errors:[{row, reason}]}` | 404; 400; 409 `sold_out`; 413 `payload_too_large` |
| R134 | GET | `/api/orgs/{orgId}/events/{eventId}/attendees.csv` | o/s | — | `200` `text/csv`: `ticket_id,email,name,ticket_type,seat,status,checked_in_at` (delta-2) | 404 |
| R136 | PUT | `/api/orgs/{orgId}/events/{eventId}/cover` | o/s | `multipart/form-data`, field `file` (PNG/JPEG by magic bytes) | `200 {cover_url}` | 404; 400 `unsupported_media_type`; 413 `payload_too_large` |
| R138 | GET | `/api/events/{eventId}/cover` | none | — | `200` image bytes, `Content-Type: image/png`\|`image/jpeg` | 404 |
| R140 | POST | `/api/orgs/{orgId}/webhooks` | owner, lead (delta-1) | `url` str req (http/https), `events` str[] req (from R144) | `201 {webhook, secret}` | 404; 403 staff; 400 |
| R141 | GET | `/api/orgs/{orgId}/webhooks` | owner, lead (delta-1) | `limit`, `cursor` | `200 {items:[webhook], next_cursor}` (no secrets) | 404; 403 |
| R142 | DELETE | `/api/orgs/{orgId}/webhooks/{webhookId}` | owner, owning lead (delta-1) | — | `204` | 404; 403 |
| R143 | GET | `/api/orgs/{orgId}/webhooks/{webhookId}/deliveries` | owner, owning lead (delta-1) | `limit`, `cursor` | `200 {items:[{…, status_code: int\|null, created_at}], next_cursor}` | 404; 403 |
| R159 | POST | `/api/orgs/{orgId}/teams` | owner (root); lead of parent or an ancestor (child) (delta-1) | `name` str req, `parent_team_id` str\|null opt | `201 {team}` | 404 parent not a team of the org; 403; 400 `validation_error`, `team_too_deep` |
| R160 | GET | `/api/orgs/{orgId}/teams` | member (delta-1) | `limit`, `cursor` | `200 {items:[team], next_cursor}` | 404 |
| R161 | PATCH | `/api/orgs/{orgId}/teams/{teamId}` | owner (delta-1) | `name` str, `parent_team_id` str\|null (≥1 of them) | `200 {team}` | 404 team/parent not of the org; 403; 400 `validation_error`, `team_cycle`, `team_too_deep` |
| R162 | DELETE | `/api/orgs/{orgId}/teams/{teamId}` | owner (delta-1) | — | `204` | 404; 403; 409 `team_not_empty` |
| R166 | GET | `/api/orgs/{orgId}/teams/{teamId}/members` | member (delta-1) | `limit`, `cursor` | `200 {items:[{user, role}], next_cursor}` | 404 |
| R167 | POST | `/api/orgs/{orgId}/teams/{teamId}/members` | owner; lead of the team or an ancestor (delta-1) | `user_id` str req, `role` `lead`\|`member` req | `201 {team_id, user, role}` | 404 team; 404 user not an org member; 403 (R168); 400; 409 `already_member` |
| R170 | DELETE | `/api/orgs/{orgId}/teams/{teamId}/members/{userId}` | owner; lead of the team or an ancestor (delta-1) | — | `204` | 404 team; 404 user not in the team; 403 (R168) |
| R188 | POST | `/api/orgs/{orgId}/events/{eventId}/promo-codes` | o/s, covers the event (delta-2) | `code` str req (`^[A-Za-z0-9-]{4,32}$`), `discount_type` `percent`\|`amount` req, `discount_value` int req (1–100 percent; ≥1 amount), `max_redemptions` int≥1\|null opt, `ticket_type_ids` str[] opt, `starts_at`/`ends_at` UTC ts opt, `active` bool opt (default true) | `201 {promo_code}` | 404 (event hidden/unknown); 400 `validation_error` (incl. another event's ticket type, `ends_at` ≤ `starts_at`); 409 `promo_code_taken`, `event_cancelled` |
| R189 | GET | `/api/orgs/{orgId}/events/{eventId}/promo-codes` | o/s, covers the event (delta-2) | `limit`, `cursor` | `200 {items:[promo_code], next_cursor}` | 404 |
| R190 | PATCH | `/api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}` | o/s, covers the event (delta-2) | `max_redemptions` int≥1\|null, `ends_at` UTC ts\|null, `active` bool (≥1 of them; any other field → 400) | `200 {promo_code}` | 404; 400; 409 `max_redemptions_below_used`, `event_cancelled` |
| R222 | GET | `/api/events/{eventId}/ticket-types/{ttId}/seats` | none (delta-2) | `limit`, `cursor` | `200 {items:[{label, status}], next_cursor}` | 404 event not published / type not in event |
| R231 | POST | `/api/tickets/{ticketId}/transfer` | auth, current holder (delta-2) | `to_email` str req (email, ≠ current holder) | `200 {ticket}` | 404 not the holder/unknown; 400; 409 `ticket_void`, `ticket_checked_in`, `transfer_closed`, `transfer_limit_reached` |
| R232 | GET | `/api/tickets/{ticketId}` | auth, current holder (delta-2) | — | `200 {ticket}` | 404 |

### 2.2 Error body and codes (R10, R11, R13)
- Shape, exactly: `{"error": {"code": "<code>", "message": "<string>"}}`. No other top-level keys required; we may add `error.details` (field list) on `validation_error` only.
- Codes, exactly:

| Status | Codes |
|---|---|
| 400 | `validation_error`, `invalid_local_time`, `invalid_card`, `max_per_order_exceeded`, `unsupported_media_type`, `team_too_deep` (delta-1), `team_cycle` (delta-1), `invalid_promo_code` (delta-2) |
| 401 | `unauthenticated` |
| 402 | `payment_declined` |
| 403 | `forbidden` |
| 404 | `not_found` |
| 409 | `email_taken`, `slug_taken`, `already_member`, `last_owner`, `no_ticket_types`, `event_cancelled`, `quantity_below_sold`, `sold_out`, `sales_closed`, `idempotency_conflict`, `invalid_order_state`, `already_refunded`, `ticket_checked_in`, `not_sold_out`, `already_on_waitlist`, `already_checked_in`, `ticket_void`, `team_not_empty` (delta-1) (`already_member` also for team membership), `promo_code_taken`, `promo_code_exhausted`, `promo_code_already_used`, `max_redemptions_below_used`, `seat_unavailable`, `transfer_closed`, `transfer_limit_reached` (delta-2) |
| 413 | `payload_too_large` |
| 429 | `rate_limited` |

- Precedence: **401 → 404 → 403 → 400 → 409** (402, 413, 429 placement: see §4).

### 2.3 Formats
- **IDs**: opaque strings, unguessable (decision: random UUIDv4 or ≥128-bit random, see §4).
- **Timestamps** (responses): UTC ISO 8601 with `Z`, e.g. `2027-03-14T14:00:00Z`.
- **Local times**: `starts_at_local`, `ends_at_local` as `YYYY-MM-DDTHH:MM` (no offset).
- **Money**: integer cents (`price_cents`, `fee_cents`, `price_paid_cents`, `tax_cents`, `subtotal_cents`, `discount_cents`, `fees_cents`, `refunded_cents` (delta-2), `total_cents`, `amount_cents`, `gross_cents`, `refunded_cents`, `net_cents`).
- **Field casing**: `snake_case` everywhere, exactly as listed: `starts_at_local`, `ends_at_local`, `starts_at`, `ends_at`, `cover_url`, `ticket_types`, `ticket_type_id`, `price_cents`, `max_per_order`, `sales_start`, `sales_end`, `remaining`, `total_cents`, `expires_at`, `card_last4`, `holder_email`, `checked_in_at`, `ticket_ids`, `next_cursor`, `gross_cents`, `refunded_cents`, `net_cents`, `amount_cents`, `created_at`, `status_code`, `imported`, `errors`, `row`, `reason`, `position`.
- **Enums**: role `owner`|`staff`; team role `lead`|`member` (delta-1); event status `draft`|`published`|`cancelled`; order status `pending`|`paid`|`cancelled`|`expired`|`partially_refunded`|`refunded`; ticket status `valid`|`void`|`checked_in`; ledger type `payment`|`refund`; webhook types per R144; promo `discount_type` `percent`|`amount`, seat status `available`|`held`|`sold` (delta-2).
- **Mock cards**: `4242424242424242` → success; `4000000000000002` → 402 `payment_declined`; anything else → 400 `invalid_card`.
- **Health body**: exactly `{"status":"ok"}`.

### 2.4 Lists and pagination (R14–R16)
- Params: `limit` (default **50**, max **100**, >100 clamps to 100, <1 → 400), `cursor` (opaque, server-issued; foreign/garbled → 400).
- Response: `{"items": [...], "next_cursor": "<string>" | null}`; ledger adds `summary`.
- Ordering: **oldest first** (by creation, tiebreak by id) for every list: `GET /api/orgs`, members, org events, public events, me/orders, me/tickets, org orders, ledger, attendees, webhooks, deliveries, teams, team members (delta-1), promo codes, seat map (by creation / seat list order) (delta-2).

### 2.5 Defaults and limits
- `max_per_order` default **10**; range 1–1,000.
- `price_cents` 0–100,000,000; `quantity` 1–1,000,000; `fee_cents` 0–100,000,000 (default 0); `tax_rate_bps` 0–2,500 (default 0); `seats` 1–5,000 labels of 1–10 chars; promo `code` 4–32 chars; 3 transfers per ticket (delta-2).
- Password 10–1,024 chars. Slug `[a-z0-9-]`, 3–40.
- `Idempotency-Key` 1–255 printable ASCII; remembered ≥ 24 h, per user.
- Token lifetime 24 h. Login lockout: >10 failures / email / 60 s → 429.
- Hold: `ORDER_HOLD_SECONDS` (600). Webhook: 5 attempts total, 5 s timeout, backoff `WEBHOOK_RETRY_BASE_SECONDS × 2^(attempt−1)` (2, 4, 8, 16 s).
- CSV import: ≤ 1,048,576 bytes and ≤ 1,000 data rows, else 413. Cover: ≤ 5,242,880 bytes, else 413.
- Other string length limits and JSON body cap: see §4.

### 2.6 Object shapes (decision; field names from the spec are fixed, extras are ours)
- `user`: `id, email, name, created_at` (never password hash or token).
- `org`: `id, name, slug, created_at`; in `GET /api/orgs` items also `role`.
- `event`: `id, org_id, team_id (delta-1; null = no team), tax_rate_bps (delta-2), title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, status, cover_url, created_at`. `team_id` also on public routes (R179).
- `team` (delta-1): `id, org_id, name, parent_team_id (null for a root team), created_at`.
- team member (delta-1): `{user, role}` in lists; `{team_id, user, role}` from POST.
- `ticket_type`: `id, event_id, name, price_cents, fee_cents (delta-2), seated (delta-2), quantity, max_per_order, sales_start, sales_end, remaining, created_at`.
- `order`: `id, user_id, event_id, items:[{ticket_type_id, quantity, seats (delta-2; null for unseated), unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents}], promo_code (delta-2; upper case or null), subtotal_cents, discount_cents, fees_cents, tax_cents (delta-2), total_cents, status, expires_at, card_last4, created_at`.
- `ticket`: `id, order_id (null for comp), ticket_type_id, event_id, holder_email, holder_name, code (omitted where the caller may not see it, R241), seat (delta-2), price_paid_cents, fee_cents, tax_cents, refunded_cents (null unless void) (delta-2), transfer_count (delta-2), status, checked_in_at, created_at`.
- `refund`: `id, order_id, ticket_ids, amount_cents, created_at`.
- `ledger_entry`: `id, org_id, order_id, type, amount_cents, created_at`.
- `promo_code` (delta-2): `id, event_id, code (upper case), discount_type, discount_value, max_redemptions, ticket_type_ids, starts_at, ends_at, active, redemptions, created_at`.
- seat (delta-2): `{label, status}`.
- `webhook`: `id, url, events, created_at` (secret only in create response, top level).
- `delivery`: `id, webhook_id, event_id (the webhook event's id), type, attempt, status_code, created_at`.

---

## 3. Invariants under concurrency

| Invariant | R-ids | How it can break |
|---|---|---|
| Sold + held ≤ quantity per ticket type, always | R76, R82, R67, R132 | Concurrent order creation, CSV import, waitlist promotion, quantity PATCH |
| Order creation is all-or-nothing | R76 | Partial holds when one line fails mid-transaction |
| Lowering quantity never goes below sold+held | R68 | PATCH racing order creation |
| One email per user (case-insensitive) | R34 | Concurrent register |
| One slug per org | R40 | Concurrent org create |
| One membership per (org, user) | R44 | Concurrent add member |
| ≥1 owner per org | R47 | Two owners demoting/removing each other at once |
| Same (user, operation, Idempotency-Key) → exactly one order / one refund | R84, R87, R110 | Concurrent same-key requests |
| An order is paid at most once; one `payment` ledger entry; tickets issued once | R91, R93 | Concurrent pay calls |
| Pay vs expiry vs cancel: exactly one terminal transition from `pending` | R94, R95, R96 | Pay racing expiry sweeper or cancel |
| A ticket is refunded at most once; refund is atomic | R109, R110 | Concurrent refunds overlapping tickets; refund vs event cancel |
| A ticket is checked in at most once | R125 | Two scanners same code |
| Refund vs check-in: a ticket can't be both refunded and checked in | R109, R125 | Concurrent refund + check-in |
| Ledger: gross = Σ paid order totals; refunded = Σ prices of tickets voided by refund/cancel | R115 | Any of the above |
| Ledger entries never updated/deleted | R113 | — |
| Waitlist: one entry per (ticket type, user); dense FCFS positions | R116, R117 | Concurrent join/leave/promote |
| Each released unit promotes exactly one waitlisted user; released units go public only when the waitlist is empty | R120, R122, R123 | Concurrent releases (expiry + cancel + refund) |
| One logical webhook delivery per (triggering action, webhook), across restarts | R150 | Concurrent triggers, crash between commit and send |
| Event cancel cascade is atomic and permanent | R69–R73 | Cancel racing orders, payments, check-ins |
| Team tree: no cycles, depth ≤ 5, parent and child in the same org (delta-1) | R163, R164, R165 | Two concurrent moves/creates that are each valid alone |
| A user is in a team only while an org member; one role per (team, user) (delta-1) | R167, R169, R171 | Add-to-team racing removal from the org; concurrent adds |
| Only an owner moves a user into their first team or out of their last (delta-1) | R168 | Two leads removing the same user from two different teams at once |
| An event's team is a team of its org; a team with events or children can't be deleted (delta-1) | R162, R180 | Team delete racing event create/move or child-team create |
| Redemptions of a promo code ≤ `max_redemptions`, at every moment (delta-2) | R197, R200 | Many orders with the same code at once |
| At most one live redemption (pending or paid order) per (code, user) (delta-2) | R198, R200 | Same user ordering twice at once with the same code (different keys) |
| A redemption is released exactly once when its order expires or is cancelled unpaid; never on refund (delta-2) | R199 | Expiry sweeper racing cancel or pay |
| A seat is held or sold by at most one order (delta-2) | R224, R227 | Overlapping seat orders; waitlist promotion racing a public order |
| Seated: `remaining` = available seats = quantity − held − sold (delta-2) | R221, R67 | Seat hold/release paths drifting from counters |
| A ticket's price snapshot never changes; ledger gross = Σ paid order totals, refunded = Σ `refunded_cents` of void tickets (delta-2) | R205, R209, R216 | Refunds/cancel computing amounts from current ticket type prices |
| Transfer vs check-in / refund / transfer: one winner per ticket; the old code never checks in after a transfer (delta-2) | R238, R242 | Concurrent actions on one ticket |
| `transfer_count` ≤ 3 (delta-2) | R236 | Concurrent transfers |

---

## 4. Unspecified behaviour → our decision

| Question | Decision (conservative default) | Why |
|---|---|---|
| Status for missing/invalid/expired/logged-out token | 401 `unauthenticated` | Spec table |
| Precedence of 402/413/429 vs the 401→404→403→400→409 order | 413 (body too large) is checked before parsing, so it comes first after 401 for authenticated routes (before 401 if the body cap is hit at the server layer). 429 login lockout before credential check. 402 only after all 400/409 checks pass. | Must reject size before reading; lockout "even with the right password"; payment is the last step |
| Unknown route / wrong method | 404 `not_found` in error shape | No 405 code in the table |
| Non-JSON `Content-Type` or bad JSON on JSON routes | 400 `validation_error` | 415 not in table |
| Unexpected fields in JSON bodies | 400 `validation_error` (strict schemas) | Spec lists "unexpected fields" under malformed input → 4xx; CLAUDE.md "reject unknown shapes" (ask organizers) |
| JSON body size cap | 1 MB → 413 `payload_too_large` | Spec: 413 "Request ... too large" |
| String limits | email ≤ 254, name ≤ 200, org name ≤ 200, event title 1–200, description ≤ 10,000, ticket type name 1–200, webhook url ≤ 2,048; exceeded → 400 | "huge strings" must 4xx |
| Email validation | Must contain one `@` with non-empty local and domain parts, no whitespace | Minimal, avoids rejecting valid test emails |
| Email casing stored/returned | Stored and returned as registered; uniqueness/lookup on lowercase | Case-insensitive comparison without mutating data |
| `name` required on register | Required, 1–200 chars after trim | Listed in body |
| Login returns a new token each time; multiple tokens valid concurrently | Yes | Spec silent; standard |
| Logout scope | Revokes only the presenting token | "that token is rejected" |
| Login lockout counting | Count failed attempts per lowercase email in a sliding 60 s window. Attempts 1–10 fail with 401; while ≥10 failures are in the window, every attempt (right password included) gets 429 and is not counted. Works for unknown emails too. | "More than 10 failed logins" → the 11th attempt is limited (ask organizers) |
| Token format | Opaque random ≥ 256 bits, stored hashed server-side | Revocable logout, no secrets at rest |
| ID format | UUIDv4 strings | Opaque, unguessable |
| Timestamp precision | Event `starts_at`/`ends_at` and `sales_start`/`sales_end` as `YYYY-MM-DDTHH:MM:SSZ`; others (`created_at`, `expires_at`, `checked_in_at`) as `YYYY-MM-DDTHH:MM:SS.sssZ` | Both ISO 8601 with `Z`; exact second values for event times compare cleanly |
| Local time input format | Accept `YYYY-MM-DDTHH:MM` and `YYYY-MM-DDTHH:MM:SS`; any offset/`Z` → 400 `validation_error`. Echo back as `YYYY-MM-DDTHH:MM` (seconds appended only if non-zero) | Spec example has no seconds |
| `sales_start`/`sales_end` input format | ISO 8601 with `Z` or explicit offset, normalised to UTC; no offset → 400; `null` clears on PATCH | "UTC timestamps" |
| `sales_end` ≤ `sales_start` | 400 `validation_error` | Empty window is an input error |
| Sales window boundaries | Open iff `(sales_start is null or now ≥ sales_start)` and `now < sales_end` (if set) and `now < starts_at` | "Sales always close when the event starts" |
| `description` required on event create? | Optional, default `""`; title, timezone, both local times required | Low risk either way; missing title is the likely test |
| PATCH event re-validation | Merge sent fields with stored ones, recompute UTC from (local, timezone), re-check DST and `ends_at > starts_at` | "PATCH changes only the fields sent" |
| Editing a published event | Allowed (owner/staff) | Spec only forbids cancelled |
| Creating or publishing an event whose start is in the past | Allowed (no rule forbids it); ordering is then `sales_closed` | Spec only constrains `ends_at > starts_at`; R73 needs started events |
| PATCH with empty body | 200, unchanged | Harmless |
| Ticket type names unique per event? | Not enforced (no 409 code exists). CSV import matches by exact (case-sensitive) name; if several match, row error "ambiguous ticket_type" | No code in the table for duplicates |
| Price change after sales | Affects new orders only; orders snapshot `unit_price_cents`; refunds use the snapshot | Ledger invariant R115 |
| What counts as "sold" for `remaining` / `quantity_below_sold` | Non-void tickets (valid + checked_in, including comps) + units in pending orders not yet past `expires_at` | R67; void releases inventory (R107) |
| `ticket_types` in public detail | All ticket types of the event, with `remaining` | Spec silent; buyers need them |
| Started published events in `GET /api/events` | Still listed | Only status filters |
| Empty `items` array, `quantity` < 1 or non-integer, non-string `ticket_type_id` | 400 `validation_error` | Input validation |
| Unknown `ticket_type_id` (not any type) | 400 `validation_error` | Same as "doesn't belong to this event" |
| Precedence inside order creation | 404 event → 400 (key, shape, foreign type, `max_per_order_exceeded`) → 409 (`idempotency_conflict`, `sales_closed`, `sold_out`) | Spec order |
| Tickets in a pending order response | `tickets: []` until paid | Tickets are issued on payment (R93) |
| Idempotency scope and fingerprint | Keys are scoped per (user, operation), with operation ∈ {order create, refund}: separate namespaces, so the same key used for an order and for a refund never conflicts. Within an operation, a key stores path + normalised body (order lines merged per `ticket_type_id` and sorted; refund `ticket_ids` sorted). Same operation with a different path (another event/order) or body → 409 `idempotency_conflict`. | "scoped per user"; "Refunds are idempotent in the same way as orders" |
| Which responses are stored for replay | Only successful (2xx) responses; replay returns the stored status and body verbatim even if the order has since changed | "original response"; "failed doesn't use up its key" |
| Concurrent same-key requests | Serialised on (user, key); the loser waits and replays the winner's response | "exactly one order" |
| Idempotency retention | 24 h minimum (we keep 48 h) | "at least 24 hours" |
| `card_number` type | Non-string → 400 `validation_error`; any string other than the two test cards (any length) → 400 `invalid_card` | Type vs value |
| Pay with invalid card on an expired order | 400 `invalid_card` (400 precedes 409) | Precedence rule |
| `card_last4` | Stored on successful payment only; `null` otherwise | Never store full number |
| Expiry mechanism | Lazy (every read/write treats `pending` past `expires_at` as expired and transitions it) plus a background sweeper (≤ 1 s cadence) that releases inventory and promotes waitlist | Correct reads, timely release |
| Order cancel/pay by owner/staff of the org (not buyer) | 403 `forbidden`; anyone else → 404 | Spec |
| `order.paid` webhook triggers | Fired whenever an order becomes `paid`: card payment, free order, free waitlist promotion | "order.paid" is the natural event (ask organizers) |
| Webhook `data` per type | `order.paid`: `{order}`; `order.refunded`: `{order, refund}`; `ticket.checked_in`: `{ticket}` without `code`; `waitlist.promoted`: `{order, ticket_type_id, user_id}`; `event.cancelled`: `{event}` | "objects the API returns"; no codes |
| Which org's webhooks fire | Webhooks of the org owning the event | Multi-tenant |
| Refund `ticket_ids` empty, duplicate ids, non-string | 400 `validation_error` | Input validation |
| Refund ticket id unknown or from another order | 400 `validation_error` | "A ticket from another order returns 400" |
| Refund precedence among ticket errors | 400 (foreign/unknown) → 409 `already_refunded` → 409 `ticket_checked_in`, evaluated over all tickets; nothing refunded on any failure | Spec precedence 400 before 409 |
| Refund of an order not in `{orgId}` | 404 | Tenant isolation |
| Refund on an order that isn't `paid`/`partially_refunded` | 409 `invalid_order_state` is checked before the `ticket_ids` are validated against the order (a pending order has no tickets to name) | Order state is the first failing condition; exception to 400-before-409 |
| Event cancellation refunds | One `refund` ledger entry per paid order affected (sum of its non-void tickets' prices), one `order.refunded` per order; order → `refunded`. Pending orders → `cancelled` (one already past `expires_at` → `expired`, as the sweeper would record it; D38, D22). Comp tickets voided with no ledger entry. Released inventory does not promote (waitlist cleared). | "with ledger entries and `order.refunded` webhooks" |
| Checked-in tickets on event cancel | Voided and refunded (if paid) | "checked-in tickets included" |
| Waitlist join preconditions order | 404 (unknown/unpublished event or ticket type not in event) → 409 `sales_closed` (event started) → 409 `already_on_waitlist` → 409 `not_sold_out` | Spec lists 404/sales_closed first |
| Waitlist promotion when sales are closed (event started) | No promotion; inventory just released | Can't create an order outside the window (ask organizers) |
| Promoted order and `sales_end` passed but event not started | Promotion still happens | Waitlist only requires "hasn't started" |
| Promoted user's position after promotion | Removed → `GET .../waitlist/me` 404 | "They are removed" |
| Leave/get waitlist on unpublished/unknown event | 404 | Hidden resource |
| Raising `quantity` with people waiting | Not a release: no promotion; the new units are on public sale (D39) | R120 lists cancel, expiry, refund |
| Attendees list contents | All tickets of the event, every status, oldest first; each with `holder_email`, `holder_name`, `status`, `ticket_type_id`, `checked_in_at` | "tickets with holder and status" |
| Holder name for purchased tickets | Buyer's `name` at purchase time | Tickets need a name for `?q=` and CSV |
| `/api/me/tickets` contents | All statuses, matched case-insensitively on `holder_email` | Spec silent |
| Check-in on a cancelled event | Tickets are void → 409 `ticket_void` | Follows from R69 |
| Check-in time restrictions | None (any time, any event status) | Spec silent |
| CSV import header | Required; must contain exactly `email`, `name`, `ticket_type` (any order, case-insensitive, trimmed); otherwise 400 `validation_error` | "with a header row" |
| CSV import invalid rows | Bad email, empty name, unknown ticket type, wrong column count → `{row, reason}` | Spec |
| CSV import missing `file`, not UTF-8, unparseable | 400 `validation_error` | Input validation |
| CSV import on cancelled event | 409 `event_cancelled` | Treat as editing ticket inventory |
| CSV import on draft event | Allowed | Spec silent |
| CSV size vs row check order | 413 before row validation and `sold_out` | Size first |
| CSV export escaping | RFC 4180 quoting; any cell starting with `=`, `+`, `-`, `@`, tab or CR is prefixed with `'` | OWASP CSV injection guidance |
| CSV export ordering, empty values | Oldest first; `checked_in_at` empty when null; `Content-Disposition: attachment` | — |
| `cover_url` value | `/api/events/{eventId}/cover` (relative path) | Stable; replaced in place |
| Cover GET with no cover / unpublished event | 404 | Public route rules |
| Cover upload on cancelled event | 409 `event_cancelled` | Editing a cancelled event |
| Webhook `events` empty / unknown type / duplicates | 400 `validation_error` | Input validation |
| Webhook host that doesn't resolve at registration | Accepted. 400 `validation_error` only if the host (literal IP or any resolved address) is in a blocked range, unless it is in `WEBHOOK_ALLOWED_HOSTS`. Delivery-time resolution and IP pinning still block every attempt. | Spec rejects hosts that "resolve to" a blocked address; the delivery-time check is the real guard (ask organizers) |
| Allowed hosts | Exact hostname match, case-insensitive; IP checks skipped entirely for them | "The one exception" |
| Webhooks per org | At most 1,000 per org (owner and lead webhooks together), counted under the org row lock; the 1,001st → 400 `validation_error`. Bounds fan-out per action and one tenant's share of the worker (D11) | Security baseline: limits |
| Webhook creator leaves the org | An org-wide webhook keeps receiving every event "as before" (Addendum A), whether or not its creator is still a member; owners can still list and delete it. A demoted owner's webhook stays org-wide (D28) but they can no longer manage it | R155; spec silent |
| SSRF block at delivery time | Resolve and pin the IP per attempt; blocked → recorded as failed attempt with `status_code: null`, retried per schedule | Counts as "no response" |
| Blocked ranges | IPv4/IPv6 loopback, RFC 1918, link-local (169.254/16 incl. metadata, fe80::/10), unique-local fc00::/7, 0.0.0.0/8, CGNAT 100.64/10, IPv4-mapped IPv6 of these, `metadata.google.internal`; also ::/96 (IPv4-compatible), NAT64 64:ff9b::/96 and 64:ff9b:1::/48, 6to4 2002::/16, Teredo 2001::/32, site-local fec0::/10, 100::/64, multicast and reserved | "loopback, private, link-local or cloud metadata" |
| Webhook secret format | 32 random bytes, hex | Strong HMAC key |
| Webhook attempt with no response within 5 s, connection error or blocked IP | Recorded in deliveries with `status_code: null` | "`status_code` (null if there was no response)" |
| Deleted webhook | Pending retries dropped | Spec silent |
| Delivery ordering | Not guaranteed across events | Async retries |
| Members list ordering | By membership creation | Oldest first |
| Owner removing/demoting self | Allowed unless last owner | Spec only guards last owner |
| `GET /api/orgs` ordering | By org creation (oldest org first), not by when the caller joined | "oldest first" for orgs (D18) |
| Member PATCH/DELETE precedence | 404 caller not a member → 404 target not a member → 403 caller not owner (all read before the org lock) → (owners: lock, 404 target) → 400 body → 409 `last_owner` → 403 if the caller lost the owner role while waiting for the lock | R13 order; target lookup needs no body (D18) |
| Add member precedence | 404/403 for the caller → 400 body → 404 unknown email → 409 `already_member` | The email lookup needs a valid body (D18) |
| Two owners demoting each other at once | Serialised on the org row; the loser gets 409 `last_owner` (its owner role is read before the lock, and the last-owner rule runs before the role is re-checked) | R47 "also when two owners demote each other at the same moment" (D18) |
| PATCH member to same role | 200, unchanged | Idempotent |
| Rate limits elsewhere | Only login is rate-limited | Spec only defines login |
| Time zone given as an offset (`+05:00`) or alias outside the tz database | 400 `validation_error`; only IANA-style names the runtime knows | "IANA name" (R55, D5) |
| Malformed id (not a UUID) | In a path: 404 `not_found`; in a JSON body: 400 `validation_error`; stray DB value/constraint errors map to 400/409, never 500 | R12, R157 (D19) |
| Overload (DB pool exhausted, statement timeout) | 503 `service_unavailable` in the error shape with `Retry-After: 1`; never a hang or 500 (D21) | R154 "correctness under load"; the spec's code list has no overload code |
| Expiry checked after waiting on a lock | Compared with the wall clock after the lock (`clock_timestamp()`), not the transaction start (D22) | R95 "even if the order still shows `pending`" |
| Total tickets in one order | At most 1,000 units across all lines (the largest `max_per_order`); more → 400 `validation_error`, checked after `max_per_order_exceeded` (D24) | Bounds ticket rows and stored replays per request |
| Who "can see" an event (delta-1) | Org owner: every event. Staff with no team membership in the org: every event. Otherwise: events with `team_id` null or in the subtree of a team they belong to. Evaluated per request from current data; one predicate for every route and list (D25) | R172–R178 |
| Staff in teams set a `team_id` on create that is a team of the org but not one they cover (delta-1) | 403 `forbidden`; 404 only when the id isn't a team of this org (D26) | The team exists and is visible in `GET .../teams`, so hiding it gains nothing; R13 404 → 403 |
| Event create/PATCH precedence with `team_id` (delta-1) | 404 event hidden or unknown → 404 well-formed `team_id` not a team of the org → 403 (not covered on create; move not allowed, R182) → 400 body (a malformed `team_id` is 400) → 409 `event_cancelled` (D26) | R13; R180 says "otherwise 404" |
| PATCH sending the event's current `team_id` (delta-1) | Not a change; allowed for anyone who may edit the event (D26) | "Changing an existing event's `team_id`" |
| Staff in no team moving an event to a team (delta-1) | 403: only owners, or leads of both teams, may change `team_id` | R182 lists the only two ways |
| Owner who also leads a team (delta-1) | Owner rules win: whole-org ledger, org-wide webhooks (D27) | R173 "changes nothing for them" |
| Which ledger entries a lead sees (delta-1) | Entries whose order's event they lead now (current `team_id`, current lead memberships), any event status; `summary` over the same set. Staff who lead nothing → 403 (D27) | R184 |
| Refund by a lead (delta-1) | Event they lead → allowed; event they can see but don't lead → 403; event they can't see → 404 (D27) | R183, R176 |
| Webhook scope (delta-1) | Fixed at creation: created by an owner → org-wide; created by a non-owner lead → lead-scoped, filtered at fire time by the creator's current leads. Owners list and delete every webhook in the org, leads' included. A lead sees and deletes only their own; another lead's → 404. Managing webhooks needs the owner role or ≥1 lead membership now, else 403 (D28) | R185, R186, R173 |
| "a team of that subtree" for a lead adding a user (delta-1) | The user must already be in some team inside the subtree of a team the caller leads that contains the target team (D29) | R168 |
| First / last team (delta-1) | Counted over the user's teams in this org (D29) | R168 |
| Team create precedence (delta-1) | 404 caller not a member → 400 malformed `parent_team_id` → 404 parent not a team of the org → 403 (root by non-owner; child by someone not leading the parent or an ancestor) → 400 body → 400 `team_too_deep` (D29) | R13, R159, R165 |
| Team PATCH/DELETE precedence (delta-1) | 404 team → 403 non-owner → 400 body (empty body → 400) → 404 parent not of the org → 400 `team_cycle` → 400 `team_too_deep`; DELETE: 404 → 403 → 409 `team_not_empty` (D29) | Parent lookup needs a valid body, as D18 |
| Team member add precedence (delta-1) | 404 team → 403 caller can't manage this team (not owner, not lead of it or an ancestor) → 400 body → 404 user not an org member → 403 lead limits (R168) → 409 `already_member` (D29) | R13, D18 |
| Team member remove precedence (delta-1) | 404 team → 404 user not in the team → 403 caller can't manage this team → 403 last team (lead) (D29) | Same as member PATCH/DELETE (P3) |
| Team name (delta-1) | String 1–200 chars, not unique, same rules as an event title | Input validation |
| Moving a team (delta-1) | New parent's level + height of the moved subtree ≤ 5, else `team_too_deep`; `parent_team_id: null` makes it a root | R163 "any team would be deeper" |
| `team_not_empty` (delta-1) | Any child team, or any event with that `team_id` in any status | R162 |
| Team lists (delta-1) | `GET .../teams` and team members: every member of the org sees every team, oldest first, not filtered by coverage | Spec: "Any org member" |
| Orders of hidden events (delta-1) | `GET /api/orders/{id}`: buyer always; else an org member who can see the event; else 404. Pay/cancel: buyer; org member who can see the event → 403; else 404 | R25, R26, R176, R178 |
| Concurrency of team changes (delta-1) | Team create/move/delete and team-member add/remove lock the org row (`FOR UPDATE`); event create/PATCH with a `team_id` takes the org row `FOR SHARE`. Access checks on other routes read without locks (D30) | Cycles, depth, first/last team, delete vs new event |
| Order-create precedence with promo codes and seats (delta-2) | 404 event → 400 (key, shape, foreign type, `quantity`/`seats` mismatch, unknown/duplicate seat, `max_per_order_exceeded`, total units, `invalid_promo_code`) → 409 `idempotency_conflict` → `sales_closed` → `promo_code_already_used` → `promo_code_exhausted` → `seat_unavailable` → `sold_out` (D33) | R13; user-specific before global; nothing held on any failure |
| `invalid_promo_code` checks (delta-2) | Unknown code for this event, `active = false`, now < `starts_at` or now ≥ `ends_at`, or no line of an eligible ticket type → the same 400 with one fixed message (D33) | R196 "All four cases use the same message" |
| What "redeemed" means for `promo_code_already_used` (delta-2) | A live redemption: a `promo_redemptions` row, which exists only while its order is pending and not past `expires_at`, or was paid (paid, partially refunded, refunded). Released (row deleted) on expiry or unpaid cancel in the same transaction (sweeper, lazy expiry, order cancel, event cancel); an expired order the sweeper hasn't reached is released when someone next redeems that code. Refunds never release (D33, review #10) | R198, R199 |
| `redemptions` count (delta-2) | Stored counter, changed only under the code's row lock: one conditional `UPDATE ... SET redemptions = redemptions + 1 WHERE max_redemptions IS NULL OR redemptions < max_redemptions` (row count 0 → `promo_code_exhausted`), and on release a decrement by the number of redemption rows actually deleted (`DELETE ... RETURNING`), so two releasers never double-count. A plain UNIQUE (code, user) on the live-only rows gives one live redemption per user (D33) | R197, R199, R200 |
| Promo DB-error backstop (delta-2) | The redemption-count check constraint maps to 409 `promo_code_exhausted`, the one-live-redemption unique key (`promo_redemptions_one_per_user`) to 409 `promo_code_already_used`, the per-event code index to 409 `promo_code_taken`, the seat label index to 400 `validation_error` (D19). Already-used is checked explicitly before the counter is incremented (D33) | Backstop only; handlers check first |
| Promo lock order (delta-2) | idempotency key → ticket types (sorted by id) → promo code row → seats (sorted); the sweeper and cancel take the same order (D33); exception: codes released by lazy expiry inside an order create may be locked before the redeemed code (deadlock retried, D33) | No deadlocks under R200/R227 load |
| Promo code on a free result (delta-2) | A code that makes `total_cents` 0 creates a `paid` order (R81, R208) and counts as a redemption | "counts from the moment the order is created" |
| Promo `code` uniqueness and casing (delta-2) | Stored upper case; unique per event on the upper-cased code → 409 `promo_code_taken`; lookups upper-case the input | R191 |
| Promo `ticket_type_ids` (delta-2) | Duplicates collapse; any id not a ticket type of this event (unknown, malformed, other event) → 400 `validation_error`; returned as a list (empty = every ticket type) | R193 |
| Promo time window (delta-2) | Works iff (`starts_at` null or now ≥ `starts_at`) and (`ends_at` null or now < `ends_at`), like sales windows; PATCH `ends_at` must stay after `starts_at` (else 400); `null` clears it | R194 |
| Promo routes on a cancelled event (delta-2) | Create/PATCH → 409 `event_cancelled`; list works. Draft events allowed (D33) | R54 "editing a cancelled event" |
| Promo PATCH precedence (delta-2) | 404 event hidden/unknown → 404 promo not of this event → 400 body (unknown/immutable field, empty body) → 409 `event_cancelled` → 409 `max_redemptions_below_used` (D33) | R13 |
| Tax rounding (delta-2) | Integer math: `tax = ((price_paid + fee) × bps + 5000) div 10000` (non-negative inputs, halves up) (D34) | R205 |
| Price snapshot storage (delta-2) | Per order line at creation: unit price, unit discount, unit fee, unit tax (all tickets of one line cost the same); tickets copy them when issued; order totals are sums over lines × quantity. Waitlist promotions price at promotion time with no promo (D34) | R205, R209, R202 |
| `refunded_cents` on tickets (delta-2) | `null` while the ticket isn't void; set when voided: refund → `price_paid + tax`; event cancel → `price_paid + fee + tax`; comps → 0 (D34) | R214 |
| Ledger `fees_cents` / `tax_cents` (delta-2) | Over tickets of paid orders (the caller's ledger scope): `fees_cents` = Σ fee − Σ fee of tickets refunded by event cancel; `tax_cents` = Σ tax − Σ tax of void tickets refunded (refund or cancel). Same filter as the items (D27) (D34) | R215 "charged and not refunded" |
| Seat label uniqueness (delta-2) | Case-insensitive within a ticket type (`A1` and `a1` together → 400); returned as created (D35) | R218 "orders match them, ignoring case" |
| Seated order lines (delta-2) | `seats` 1..`max_per_order` labels; lines for the same type merge (seats concatenated); a label repeated within a line or across lines, ignoring case → 400 `validation_error`; fingerprint uses lower-cased, sorted labels (D35) | R223, R225 |
| Seats of expired holds (delta-2) | A seat held by a pending order past `expires_at` counts as available everywhere before the sweeper runs: seat map status, `remaining`, and order create (which releases that hold under the ticket-type lock first) (D35) | Same as `remaining` (D17) |
| Seat map on unpublished event or a type not in the event (delta-2) | 404 | R222 "for published events" |
| Seated `PATCH` (delta-2) | `seats` in any PATCH → 400; `quantity` on a seated type → 400; `fee_cents`, price etc. allowed | R220 |
| Waitlist on a seated type (delta-2) | Join needs `remaining` (available seats) = 0. Each freed seat promotes the first in line to a pending order for that seat (D35) | R228 |
| Transfer precedence (delta-2) | 404 not the current holder / unknown / malformed id → 400 body (`to_email` invalid or equal to the holder's email, ignoring case) → 409 `ticket_void` → `ticket_checked_in` → `transfer_closed` (event not published, or `clock_timestamp()` ≥ `starts_at`) → `transfer_limit_reached` (D36) | R13; status first so races fail "as if it had already happened" |
| Transfer locking (delta-2) | `SELECT … FOR UPDATE` on the ticket row `WHERE id = $1 AND lower(holder_email) = lower(caller email)`; no row → 404 (the holder is never checked before the lock). After the lock: body 400, then status, event window and `transfer_count`. Never lock the order (refunds lock order → tickets) (D36) | R242 |
| `holder_name` after a transfer (delta-2) | ~~The recipient's account name if an account with that email exists at transfer time, else `null`~~ Always `null` (Nate, F23 security review: an account name would let any buyer probe which emails have accounts) (column becomes nullable; the 1–200 length check stays for non-null values) (D36) | Recipient "doesn't need an account" |
| Who sees `code` (delta-2) | Shown to: the current holder (email match, ignoring case); an org owner/staff who can see the event (order detail, attendees, CSV, check-in). Omitted (key absent) for the buyer's tickets held by someone else, in the transfer response, and in every webhook (D36) | R241, R146 |
| Transfer response (delta-2) | `200 {ticket}` with the new holder, `transfer_count`, and no `code` (the caller is no longer the holder) (D36) | R241 |
| `ticket.transferred` data (delta-2) | `{ticket (no code), from_email, to_email}`; routed like other event-scoped webhooks (org-wide + leads of the event, D28) | R240 |
| Passing features through delta-2 | F2–F8, F17, F18 keep `passes: true`: with `fee_cents` and `tax_rate_bps` defaulting to 0 and no transfers, none of their tests contradicts delta-2 (D37) | Nate |

---

## 5. Questions for organizers (ranked by risk)

1. **Unexpected JSON fields**: reject with 400, or ignore? (Affects every POST/PATCH test.)
2. **Login lockout**: is the 11th failed attempt the first 429, or the 12th? Do 429 responses extend the window?
3. **`order.paid`**: does it fire for free orders and free waitlist promotions?
4. **Event cancellation ledger**: one `refund` entry per order, or one per ticket? Is the order status `refunded` afterwards?
5. **Timestamp precision**: any requirement on fractional seconds (e.g. tests comparing `starts_at` to `2027-03-14T14:00:00Z`)?
6. **Waitlist promotion after the event starts / after `sales_end`**: promote, or just release?
7. **Precedence for 402/413/429** relative to 401→404→403→400→409.
8. **`tickets` in a pending order response**: empty until paid, or placeholder tickets?
9. **Webhook delivery to a blocked address**: recorded attempt with `status_code: null` and retried, or dropped?
10. **`cover_url`**: relative path OK, or absolute URL expected?
11. **Holder name** for purchased tickets (attendee search, CSV export): buyer's name?
12. **Ticket type name uniqueness** within an event (CSV import relies on names).
13. **Webhook registration with an unresolvable host**: accept (blocked only at delivery), or reject with 400?
14. **Promo precedence** (delta-2): `promo_code_already_used` before `promo_code_exhausted` when both apply?
15. **Ledger `fees_cents`/`tax_cents`** (delta-2): exact definition of "charged and not refunded" for fees refunded by event cancel.
16. **`holder_name` after a transfer** (delta-2) to an email with no account.
