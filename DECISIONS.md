# DECISIONS.md

Judgment calls where the spec (`spec/original.md`) is silent. The full list is
the "Unspecified behaviour" table in `SPEC.md` §4. This file records the ones
with the most impact as short ADRs. Each entry says which requirements it touches.

## D1. Strict input: unknown JSON fields are rejected (R157)

- **Context:** The spec says malformed input, including "unexpected fields", gets a 4xx response.
- **Decision:** Every JSON body is validated against a strict schema. Unknown fields, wrong types, non-JSON content types, and bodies over 1 MB are rejected with 400 `validation_error` (413 `payload_too_large` for size). Unknown routes return 404 `not_found` in the error shape.
- **Consequence:** A client that sends extra fields is refused. This is an open question for the organisers.

## D2. Error precedence includes 413, 429 and 402 (R13)

- **Context:** The spec orders 401 → 404 → 403 → 400 → 409 but does not place 402, 413 or 429.
- **Decision:** An oversized body (413) is rejected before the body is parsed. The login lockout (429) is checked before credentials. A declined payment (402) is returned only after every 400 and 409 check passes.
- **Consequence:** An invalid card on an expired order returns 400 `invalid_card`, not 409.

## D3. Login lockout counting (R37)

- **Decision:** Failed logins are counted per lowercased email in a sliding 60-second window. The first 10 failures return 401. While 10 or more failures are in the window, every attempt returns 429 and is not counted, including attempts with the right password. Unknown emails are counted the same way.
- **Consequence:** The 11th attempt is the first 429. The window does not extend while the email is locked out.
- **Implementation (F2):** The password is checked first, outside any lock. Then a per-email advisory lock is taken, failures in the window are counted, and the attempt is either refused with 429 (at 10 or more) or, if the password was wrong, recorded as a failure. Count-and-insert is atomic, so 12 concurrent bad logins produce exactly 10 × 401 and 2 × 429. Correct-password logins that are still in flight never count as failures. A cheap count without the lock lets an email that is already locked out skip the hash. Emails are lowercased by Postgres `lower()`, the same function the unique index uses. An unknown email is checked against a dummy argon2 hash so both failure paths take about the same time (R35). Password length is counted in Unicode code points (R33).

## D4. Tokens and IDs (R7, R31, R36)

- **Decision:** Tokens are opaque and random (≥256 bits), stored hashed, and expire after 24 hours. Logout revokes only the token that was presented. All IDs are UUIDv4.
- **Consequence:** Logout works immediately. IDs carry no information about other resources.

## D5. Timestamps and local times (R6, R56–R59)

- **Decision:** Event times and sales window times are returned as `YYYY-MM-DDTHH:MM:SSZ`. Other timestamps use millisecond precision with `Z`. Local times are accepted with or without seconds and echoed back as `YYYY-MM-DDTHH:MM`. Input with an offset is rejected. A local time that falls in a DST gap is rejected with 400 `invalid_local_time`. A local time that falls in a DST overlap resolves to the earlier instant.
- **Consequence:** Responses are predictable for string comparison in tests.
- **Implementation (F4):** `src/lib/localtime.ts` uses `temporal-polyfill`. A local time is resolved with `disambiguation: "earlier"`. If the resolved wall-clock time differs from the input, the input fell in a DST gap and is rejected with `invalid_local_time`. Time zones must look like IANA names (letters, `/`, `_`, `+`, `-`) and be known to the runtime's tz database. Offset strings such as `+05:00` are rejected even though Temporal accepts them. A PATCH merges the sent fields with the stored local times and zone, then recomputes UTC, so changing only `timezone` keeps the wall-clock times.

## D6. Inventory accounting (R67, R68, R82)

- **Decision:** "Sold" means non-void tickets (`valid` + `checked_in`, comps included). "Held" means units in `pending` orders whose `expires_at` has not passed. Every write that changes inventory (order, import, promotion, quantity PATCH, release) takes a row lock on the ticket type, or uses a guarded conditional update, inside a single transaction. Orders snapshot `unit_price_cents`.
- **Consequence:** Overselling cannot happen. Later price changes do not affect refunds of earlier orders.

## D7. Idempotency (R83–R87, R110)

- **Decision:** Keys are scoped per user and per operation: order creation and refunds have separate namespaces. Within an operation, a key stores the path and a normalised body (order lines merged by ticket type and sorted; refund `ticket_ids` sorted). Only 2xx responses are stored, and they are replayed verbatim. Concurrent requests with the same key are serialised, and the second request replays the first one's response. Keys are kept for 48 hours.
- **Consequence:** A failed request doesn't use up its key. Reusing a key only conflicts within the same operation: a different event or order, or a different body, returns 409 `idempotency_conflict`. The same key used for an order and for a refund is two independent requests.

## D8. Order lifecycle (R80, R81, R88–R96)

- **Decision:** A pending order returns `tickets: []`. Tickets are issued on payment, or straight away for free orders, which are created `paid` with `expires_at: null`. `card_last4` is stored only after a successful payment. Expiry works in three layers:
  1. **Reads never lock or write.** An order that is `pending` past `expires_at` is shown as `expired`, and `remaining` counts only holds whose order hasn't expired (computed in SQL).
  2. **Writes release first.** Every inventory write (order creation, a ticket-type quantity PATCH, and later waitlist joins and CSV imports) first expires the past-due pending orders that hold the ticket types it has locked, and returns their units. It uses `FOR UPDATE SKIP LOCKED`, so it never waits on an order that a concurrent pay or cancel is settling (D17 has the lock order). A retry with an already completed key and the same body replays the stored response before the event and ticket-type checks run, so it still succeeds after the event is cancelled (R84).
  3. **A sweeper runs every second** (`startExpirySweeper`). It expires up to 200 past-due orders per transaction and releases their holds. F9 adds waitlist promotion there.

  Pay and cancel lock the order and return 409 `invalid_order_state` unless it is `pending` with `expires_at > now()` (R95).

- **Consequence:** Expired stock is visible and sellable the moment the hold ends, not up to a second later. The counters in D17 stay exact, because only a transaction holding the order's lock changes its status and its held units together.

## D9. Event cancellation cascade (R69–R73, R115)

- **Decision:** Cancellation runs in one transaction. Every non-void ticket is voided. Each affected paid order gets one `refund` ledger entry for the sum of its voided tickets' prices, moves to `refunded`, and fires one `order.refunded`. Pending orders become `cancelled`. Comp tickets are voided with no ledger entry. The waitlist is cleared, and no promotion happens. `event.cancelled` fires last.
- **Consequence:** The ledger invariant in R115 holds after cancellation.

## D10. Waitlist promotion rules (R116–R123)

- **Decision:** Promotion happens only while the event is published and has not started. After the event starts, released inventory is simply released. Promotion runs in the same transaction as the release.
- **Consequence:** No orders are created outside the sales window. This is an open question for the organisers.

## D11. Webhooks (R140–R153)

- **Decision:** Webhooks use a transactional outbox. Each triggering action inserts one row per subscribed webhook in the same database transaction. A worker delivers rows with a 5-second timeout and no redirects, retries 5 times with exponential backoff, and resumes after a restart. At registration, a host that doesn't resolve is accepted; the URL is rejected with 400 only if the host is a literal IP, or resolves to an address, in a blocked range. At delivery, the target IP is resolved and pinned for each attempt, and private, loopback, link-local and metadata ranges (IPv4 and IPv6) are blocked unless the host is in `WEBHOOK_ALLOWED_HOSTS`. A blocked attempt counts as a failure with `status_code: null`. Each event type has a fixed `data` payload (see `SPEC.md` §4), and ticket codes are never included. `order.paid` fires whenever an order becomes paid, including free orders.
- **Consequence:** Each action produces exactly one logical delivery per webhook, even across crashes, and delivery never blocks the request that triggered it.
- **Implementation (F11):** `migrations/004_webhooks.sql`, `src/lib/webhooks.ts`, `src/lib/ssrf.ts`. Payloads: order events carry `{order}` (the order view, which has no codes); ticket events carry `{ticket}` with `code` removed (`webhookTicketView`). The worker leases rows with `FOR UPDATE SKIP LOCKED` and fixes the attempt number in the lease. The number advances only if the previous attempt was recorded, so a send cut off by a crash or restart is retried under the same number once its 30 s lease expires (at-least-once, same payload `id`; still at most 5 recorded attempts). Only the sender that records an attempt changes the delivery's state, and only while that attempt is current and pending, so a stale sender can't overwrite a newer result. DNS counts against the 5 s budget. On shutdown the worker stops leasing and waits for in-flight sends before the pool closes. `order.refunded` carries `{order, refund}` per SPEC §4. Security pass (after F11): at most 1,000 webhooks per org (400 beyond; first set at 25, raised in F12 so no plausible test hits an unspecified 400), counted under the org row lock); DNS goes through c-ares (`dns.Resolver`, off the libuv threadpool, 1 s × 2 tries, cancelled at 4 s) so silent nameservers can't starve password hashing, with the system lookup kept only for allowed hosts; IPv6 ranges that embed IPv4 (::/96, NAT64, 6to4, Teredo) are blocked. Known limits: `WEBHOOK_ALLOWED_HOSTS` exempts every port and path on a listed host (R153 matches hostnames only), so list only hosts meant to receive webhooks; the worker's 50 send slots are shared across orgs without per-org fairness (the per-org cap bounds the damage). Up to 50 sends in flight per process. The registration DNS lookup has a 2 s budget; on timeout the host counts as "doesn't resolve" and is accepted. Duplicate event types in `events` are 400. URLs with credentials (`user:pass@`) are 400.

## D12. CSV handling (R129–R135)

- **Decision:** The import header must contain exactly `email`, `name` and `ticket_type`, in any order. Ticket types are matched by exact name, and a name shared by several ticket types is a row error. The 413 limits are checked before rows are validated. In the export, any cell starting with `=`, `+`, `-`, `@`, a tab or a CR is prefixed with `'`, and fields are quoted per RFC 4180.
- **Consequence:** The export is safe to open in spreadsheet apps.

## D13. Purchased-ticket holder name (R127, R128, R134)

- **Decision:** `holder_name` on a purchased ticket is the buyer's name at the time of purchase.
- **Consequence:** Attendee search and the CSV export work for every ticket, not just imported ones.

## D14. Stack: TypeScript, Fastify, PostgreSQL (all)

- **Context:** The spec allows any stack. The parts that cost the most points are concurrency (overselling, double payment, ledger balance) and security.
- **Decision:** Node 22 with TypeScript and Fastify 5, PostgreSQL 18 through `pg` with parameterized SQL only, plain SQL migrations applied at startup under an advisory lock, zod for input validation, `@node-rs/argon2` for password hashing, and `temporal-polyfill` for time zones (its `disambiguation: "reject"` and `"earlier"` options match R58 and R59 exactly).
- **Consequence:** Invariants live in Postgres constraints and transactions rather than in app memory. The app is a single process, and background workers (expiry, webhooks) run inside it.

## D15. Validation runs inside handlers, not in Fastify's schema stage (R13)

- **Context:** Fastify validates bodies before handlers run, so an invalid body sent to another tenant's resource would get 400 instead of the required 404.
- **Decision:** Body parsing never throws: invalid JSON or an unsupported content type becomes a sentinel value. Authentication runs in `onRequest`, so 401 comes first. Each handler loads the resource and checks tenancy (404), then checks the role (403), then calls `parseBody` with a strict zod schema (400), then applies business rules (409). Only an oversized body (413) is rejected before the handler runs.
- **Consequence:** The precedence 401 → 404 → 403 → 400 → 409 holds on every route. Every handler must follow this order.

## D16. List ordering and cursors (R14–R16)

- **Decision:** Every list table has an identity `seq` column. Lists are ordered by `seq` ascending. A cursor is `base64url({scope, seq})` plus an HMAC, and the scope ties it to one list (for example one org's events). A cursor that is tampered with, belongs to another list, or is garbled returns 400. The HMAC key comes from `CURSOR_SECRET`, or is generated randomly at startup.
- **Consequence:** Ordering is stable even when timestamps are equal. Cursors become invalid when the app restarts unless `CURSOR_SECRET` is set, which is acceptable for this API.

## D17. Inventory counters on ticket types (R67, R68, R82)

- **Decision:** `ticket_types.sold_count` (non-void tickets) and `held_count` (units in pending orders) change in the same transaction as the tickets or orders they count. A check constraint enforces `sold_count + held_count <= quantity`. `held_count` can briefly include a hold whose order has expired but hasn't been released yet (D8). Therefore:
  - Writes lock the ticket-type rows (in id order), release expired holds, and only then compare against the counters.
  - Reads compute `remaining = quantity − sold_count − live holds`, where live holds are the units of pending orders with `expires_at > now()`. The query uses the partial index on pending orders, so it touches only open holds.
- **Lock order:** Every transaction that changes held or sold counts locks all the ticket-type rows it will touch, in id order, before changing any of them. That covers order creation, quantity PATCH, pay, cancel and the sweeper. Order creation and PATCH also lock the other types held by the past-due orders they release (`lockAndReleaseExpiredHolds`). The sweeper picks candidate orders without locks, locks their types, then locks the orders with `SKIP LOCKED`. No transaction holds an order lock while it waits on a ticket type that another transaction holds out of order, so these paths can't deadlock on each other.
- **Consequence:** Overselling is impossible even if application code has a bug, and no read ever reports an expired hold as taken. A `quantity` PATCH below sold + live held returns 409 `quantity_below_sold`. The handler checks this itself rather than relying on the check constraint.

## D18. Org authorization and membership changes (R17–R27, R39–R47)

- **Context:** Every `/api/orgs/{orgId}/...` route needs the same rule: non-members get 404 and members without the right role get 403 (R12, R27). The org must also keep at least one owner. R47 says the last-owner 409 applies "also when two owners demote each other at the same moment".
- **Decision:** `src/lib/orgs.ts` provides `requireMember` (404 for non-members, unknown orgs and non-UUID ids) and `requireOwner` (then 403 for staff). Every org route calls one of them before it parses the body. Every membership change locks the org row (`SELECT ... FOR UPDATE`) and counts owners under that lock. PATCH and DELETE on a member run in this order:
  1. Before the lock, read the caller's role: 404 if not a member. A non-owner then gets 404 if the target is not a member, and 403 otherwise (R13: 404 before 403).
  2. Take the lock and load the target: 404 if not a member.
  3. Parse the body (400).
  4. Apply the last-owner rule: 409 `last_owner`.
  5. Re-check under the lock that the caller is still an owner, and return 403 if they lost the role while waiting for the lock.

  For `POST .../members` the body must be parsed before the email lookup, so 400 comes before the 404 for an unknown user. `GET /api/orgs` orders by org creation, not by when the caller joined.

- **Consequence:** When two owners demote or remove each other at once, one wins and the loser gets 409 `last_owner`. In a direct test, 159 of 160 demote rounds and all 80 remove rounds ended that way. The loser gets 403 only when its request reads its role after the winner has already committed. That request is then indistinguishable from a staff member's, and staff must get 403 (R23).
- **Feature split:** The permission-matrix requirements R18–R27 moved from F3 to F16. Their contract tests call events, orders, refunds, the ledger, check-in, CSV and webhooks, so F16 is sliced after F13. Each later slice still uses `requireMember` or `requireOwner`.

## D19. Malformed ids and database errors never surface as 500 (R7, R12, R157)

- **Context:** Every id is a Postgres `uuid`. A malformed id that reached a query would fail the cast and return a 500.
- **Decision:** Path params whose names end in `Id` must be UUIDs. Otherwise an `onRequest` hook, which runs after the auth hook, returns 404 `not_found` (`src/http/params.ts`). Ids in JSON bodies use the shared `id` schema, which requires a UUID, and anything else is 400 `validation_error`. As a backstop, `toErrorResponse` maps Postgres class-22 errors (invalid text, too long, out of range, bad dates) to 400 `validation_error`. It maps constraint violations (23505, 23503, 23514, 23P01) to 409, using the spec code for the named constraint (for example `orgs_slug_key` to `slug_taken` and `ticket_types_no_oversell` to `sold_out`) and `invalid_order_state` otherwise. Every other database error is still a generic 500. No SQL text is ever returned.
- **Consequence:** A missed translation in a handler degrades to a sensible 4xx instead of a 500. Handlers still translate the constraints they expect themselves, so they can return specific messages.

## D20. Event writes lock the event row; cancel lands before its cascade (R51–R54, R68)

- **Decision:** PATCH, publish, cancel and the ticket-type writes run in one transaction that locks the event row with `FOR UPDATE`. A ticket-type PATCH also locks the ticket-type row and checks `quantity >= sold_count + held_count` itself, returning 409 `quantity_below_sold`; the table's check constraint is the backstop. Precedence on these routes is 404 (org, then event), 403 (cancel: staff), 400 (body, times), then 409 (`event_cancelled`, `no_ticket_types`, `quantity_below_sold`). In F4, cancel only sets the status. F12 adds the cascade inside the same transaction.
- **Consequence:** A publish or edit can't interleave with a cancel, so once a cancel commits, every later change sees `event_cancelled` (R54, R73).

## D21. Overload fails fast as 503 (R154)

- **Context:** Without limits, a burst queues on the DB pool without bound, and requests hang or time out as 500s.
- **Decision:** The pool is bounded (`DB_POOL_MAX`, 20). A request that waits longer than `DB_POOL_WAIT_MS` (3 s) for a connection, a statement past `statement_timeout` (`DB_STATEMENT_TIMEOUT_MS`, 10 s; SQLSTATE 57014) or a server at its connection limit (53300) returns 503 `service_unavailable` in the spec's error shape with `Retry-After: 1`. 503 isn't in the spec's code list (like 500 and 501); SPEC §4 records it.
- **Consequence:** Under overload clients get a quick, retryable answer. Verified with a 2-connection pool and 20 ms wait: 300 concurrent ledger reads gave only 200s and 503s with Retry-After. The R154 load run with defaults sees no 503s.

## D22. Expiry checks after a lock use the clock, not `now()` (R95)

- **Context:** In Postgres `now()` is the transaction's start time. A pay that waited on the order's row lock past `expires_at` would compare against the earlier time and charge an expired order.
- **Decision:** Every expiry or sales-window predicate evaluated in a write path after a lock uses `clock_timestamp()`, read once after the lock (`clockAfterLock` in `src/lib/inventory.ts`): pay and cancel, the sales-window check and `expires_at` of order creation, the release queries of `lockAndReleaseExpiredHolds` and the sweeper. Lock-free reads keep `now()`.
- **Consequence:** Verified: with the order row held in psql across its expiry, a pay that started before the expiry waited 8 s and got 409 `invalid_order_state`; nothing was charged.

## D23. Refunds lock order → tickets → ticket types (R104–R111)

- **Decision:** A refund locks the order row, then all its tickets (id order), then the affected ticket types (id order, D17), and does everything in one transaction with the idempotency key. Check-in locks only the ticket row. `refund_tickets.ticket_id` is unique as the backstop for "refunded at most once".
- **Consequence:** Concurrent refunds of the same ticket serialise on the order row (one 201, the rest 409 `already_refunded`); a refund and a check-in of one ticket serialise on the ticket row, so they never both succeed.

## D24. Resource limits from the post-F8 security review

- **Context:** The security review found no cross-tenant or injection issues, but did find unbounded resource use.
- **Decision:**
  - An order holds at most 1,000 units in total (400 `validation_error`); before this, 100 lines × 1,000 meant 100,000 tickets and a ~40 MB stored replay per request.
  - A refund checks membership, the order's org and the owner role before an idempotent replay, so a caller who lost access can't replay.
  - The sweeper prunes, about once a minute, idempotency keys past 48 h, expired or revoked sessions and login failures older than an hour.
- **Deferred (README, Known limitations):** a per-IP limit on `/auth/*` (the contract suite registers thousands of users from one address); paying a pending order of a cancelled event (closed by F12's cascade); cursors are signed, not encrypted, so `seq` gaps reveal volume.

## D25. One event-access predicate for teams (delta-1: R172–R178)

- **Context:** Addendum A scopes staff in teams to the events they cover, on every event route and list.
- **Decision:** One definition, written once: a SQL fragment (recursive CTE over the caller's teams and their subtrees) plus `canSeeEvent(db, orgId, userId, eventId)` built on it. Owners and staff in no team see all; otherwise `team_id IS NULL OR team_id IN subtree(caller's teams)`. "Leads" is the same fragment over teams where the caller is `lead`. Every event-scoped route and every list (org events, org orders, order detail, attendees, CSV, covers, ledger and its summary) uses it. A hidden event is 404.
- **Consequence:** No route-by-route copies to drift; one place to test and index.

## D26. `team_id` on events: 403 vs 404 (delta-1: R179–R182)

- **Context:** R180 says a `team_id` outside the org is 404; R181/R182 don't say what staff get for a real team they may not use.
- **Decision:** A well-formed id that isn't a team of this org → 404. A team of the org that the caller may not set (not covered on create, or a move they aren't allowed) → 403 `forbidden`. A malformed id → 400. Sending the current `team_id` is not a change. Order: 404 event → 404 team → 403 → 400 → 409.
- **Consequence:** Teams are listed to all members anyway, so 403 hides nothing; R13 order holds.

## D27. Leads, owners, ledger and refunds (delta-1: R173, R183, R184)

- **Decision:** Owner rules win over lead rules (an owner who leads still sees the whole ledger). A lead's ledger and summary cover entries whose order's event they lead now, any event status. Staff who are not a lead of any team get 403 on the ledger and refunds; a lead whose teams have no events gets 200 with an empty ledger and a zero summary (Nate, on approval); a lead refunding an event they can see but don't lead gets 403; an event they can't see is 404.
- **Consequence:** A lead's ledger can change when events move between teams; `summary` always matches the items' filter.

## D28. Webhook scope is fixed at creation (delta-1: R185, R186)

- **Decision:** A webhook records its creator and scope: `org` when an owner creates it, `lead` when a non-owner lead does. A lead-scoped webhook receives an event only if its creator leads that event when it fires. Owners list and delete every webhook in the org; a lead lists and deletes only their own (another's → 404). Managing webhooks needs the owner role or at least one lead membership; otherwise 403. Built with F11. A lead manages only lead-scoped webhooks they created; an owner later demoted to staff no longer manages their org-wide ones (other owners do). An org-wide (owner-created) webhook receives every event "as before" (Addendum A), whoever created it and whether or not they are still a member (changed after the final audit; an earlier build stopped it when its creator left). Lead filter at fire time: the webhook's creator has a `lead` row on the event's team or one of its ancestors (`emitWebhookEvent`); events with no team never reach lead-scoped webhooks.
- **Consequence:** Demoting an owner doesn't silently narrow existing webhooks; a removed lead's webhooks go quiet, as R186 requires.

## D29. Team management rules and precedence (delta-1: R159–R171)

- **Decision:**
  - "A team of that subtree" (R168): the user must already be in some team inside the subtree of a team the caller leads that contains the target team. First/last team counts the user's teams in this org.
  - Create: 404 → 400 malformed parent → 404 parent not of the org → 403 → 400 body → 400 `team_too_deep`.
  - PATCH/DELETE: 404 → 403 non-owner → 400 body → 404 parent → 400 `team_cycle` → 400 `team_too_deep`; DELETE → 409 `team_not_empty` (child teams or any event).
  - Add member: 404 team → 403 can't manage → 400 → 404 user not an org member → 403 lead limits → 409 `already_member`.
  - Remove member: 404 team → 404 not in team → 403 → 403 last team.
  - Moving a team: new parent's level + moved subtree height ≤ 5.
- **Consequence:** Mirrors D18 (org members) so the two membership APIs behave alike.

## D30. Team changes serialise on the org row (delta-1)

- **Decision:** Team create/move/delete and team-member add/remove take the org row `FOR UPDATE` and check depth, cycles and first/last team under it. Event create/PATCH with a `team_id` take it `FOR SHARE`, so a team delete can't race a new event into it. `team_not_empty` is checked explicitly under the org lock (child teams, events), never left to the FK; the events→teams FK name is also mapped to `team_not_empty` in the DB-error backstop (D19) (Nate, on approval). Constraints back this up: composite FKs keep a team's parent, an event's team and a team member inside the same org; team memberships cascade from org memberships (R171) and from team delete.
- **Consequence:** Concurrent moves can't build a cycle or a 6-level tree; two leads can't remove a user from their last two teams at once. Event-route access checks read without locks.

## D31. Passing features kept through delta-1

- **Context:** Addendum A changes the wording of R18, R19, R21–R23, R25, R26, R46, R48–R51, R112, R140–R143. The /spec-delta skill resets `passes` for changed features.
- **Decision (Nate):** F2–F8 keep `passes: true`: none of their existing tests contradicts the addendum (plain staff and staff in no team behave as before). The new behaviour is tested and tracked under F17 (teams), F18 (team-scoped access) and F19 (lead powers).
- **Consequence:** Their tests stay in the Stop hook's scope while the delta is built.

## D32. Hidden events on unbuilt routes; team id casing (delta-1: R176, R181, R182)

- **Context:** R176 makes every event route 404 for hidden events, but attendees, CSV and covers are built later (F10, F13, F14). Team ids pass a case-insensitive UUID check but are compared with lowercase ids from Postgres.
- **Decision:** Stubs under `/orgs/{orgId}/events/{eventId}/...` run the D25 access check before answering 501, so a hidden event is already 404. `team_id` (and `parent_team_id`) are lowercased at the boundary. On PATCH, a malformed `team_id` is validated only after the event loads, so a hidden or unknown event stays 404 (D26 order).
- **Consequence:** The feature slices only replace the 501; access never regresses. An uppercase copy of the current `team_id` is not a move.

## D33. Promo codes: precedence, redemptions, lock order (delta-2: R188–R202)

- **Context:** Addendum B adds codes with a cap and one use per user, under concurrent orders, and doesn't order the new errors.
- **Decision:** Order create: 404 → every 400 (shape, seats, `max_per_order_exceeded`, `invalid_promo_code` with one fixed message) → 409 `idempotency_conflict` → `sales_closed` → `promo_code_already_used` → `promo_code_exhausted` → `seat_unavailable` → `sold_out`. A redemption is a row tied to the order; a unique partial index allows one live redemption per (code, user) (live = order pending and unexpired, or paid at any point). The counter moves only by `UPDATE ... SET redemptions = redemptions + 1 WHERE max_redemptions IS NULL OR redemptions < max_redemptions` (0 rows → exhausted) and by releases, which run in the same transaction as expiry (sweeper and lazy) or unpaid cancel; refunds never release. Lock order everywhere: idempotency key → ticket types (sorted) → promo code → seats (sorted). Promo create/PATCH on a cancelled event → 409 `event_cancelled`. Routes use the D25 access rule.
- **Amendments (Nate, on approval):** already-used is checked explicitly before the counter is incremented; the D19 backstop maps the count check to `promo_code_exhausted`, the one-per-user constraint `promo_redemptions_one_per_user` (originally planned as a live-redemption index) to `promo_code_already_used` and the code index to `promo_code_taken`. Migration 003 also widens the webhook event-type and delivery-type checks to include `ticket.transferred`.
- **Consequence:** The cap and one-per-user hold in the database, not in application reads; no lock cycles between orders, the sweeper and cancel.
- **Amendment (review #10, built in F21):** a partial index can't express "live" (it can't read the order or `now()`), so a `promo_redemptions` row exists only while its order is live, with a plain UNIQUE (promo_code_id, user_id). Release = `DELETE ... RETURNING` plus a decrement by the rows deleted, so lazy release and the sweeper never double-decrement; release points: expiry (`expireOrders`: sweeper and lazy), unpaid order cancel, event-cancel cascade (pending orders). Under the code's lock, before the already-used check and the increment, redeem first releases this code's redemptions of expired-but-unswept orders, so no false `already_used`/`exhausted`. Refunds never delete. The order stores and returns `promo_code` (upper case, or null). `invalid_promo_code` is checked once before the idempotency claim (it's a 400) and again under the lock. The stale release locks those orders `FOR UPDATE ... SKIP LOCKED` (an order a pay holds is left to the pay), and PATCH runs it too before comparing `max_redemptions` with the count (F21 review). Lock-order exception: within one order create, lazy expiry may release (and lock) other codes before the requested code is locked, so codes aren't always locked as one sorted batch; a resulting cycle between two creates is detected by Postgres and retried by `withTx` (40P01). Implementation: `migrations/005_promo.sql`, `src/lib/promo.ts`, `src/routes/promo.ts`.

## D34. Price snapshot, tax rounding, refunded amounts (delta-2: R203–R216)

- **Context:** Tickets are issued at payment, but prices must be fixed at order creation.
- **Decision:** Each order line snapshots unit price, unit discount, unit fee and unit tax; tickets copy them when issued. Tax = `((price_paid + fee) × bps + 5000) div 10000` in integer math. A void ticket stores `refunded_cents` (refund: price_paid + tax; event cancel: price_paid + fee + tax; comps 0); refund `amount_cents` and ledger refund entries are sums of it. Ledger `fees_cents` = fees charged minus fees refunded by event cancel; `tax_cents` = tax charged minus tax refunded; both over the caller's ledger scope (D27). Waitlist promotions price at promotion time, never with a promo.
- **Consequence:** Later price, fee or tax changes never touch existing orders; R216 is checkable from tickets alone.

## D35. Seats (delta-2: R217–R230)

- **Decision:** A `seats` table per seated ticket type (label unique on `lower(label)`, status, holding order). Holding is one conditional `UPDATE seats SET status = 'held', order_id = $o WHERE ticket_type_id = $t AND lower(label) = ANY($labels) AND status = 'available'` under the ticket-type row lock; fewer rows than requested → 409 `seat_unavailable` and the transaction rolls back. A seat held by an expired pending order counts as available everywhere (seat map, `remaining`, order create) before the sweeper runs. A label repeated within a line or across merged lines → 400. Each freed seat promotes the first waitlisted user to a pending order for that seat. Fingerprints use lower-cased, sorted labels.
- **As built (F22):** no `status` column: a seat is taken while `order_id` is set and sold once `ticket_id` is set; every release clears both. Status is derived on read (`src/lib/seats.ts`), so an expired pending hold reads as available without a write. Order create checks the seats `FOR UPDATE` before `sold_out` and claims them with the conditional UPDATE after the order row exists. The seat map 404s for an unseated type.
- **Consequence:** A seat can't be double-held even when two orders overlap; the ticket-type lock keeps `remaining` and seat status consistent.

## D36. Transfers and code visibility (delta-2: R231–R243)

- **Decision:** Lock only the ticket row with `SELECT … FOR UPDATE WHERE id = $1 AND lower(holder_email) = lower($caller)` (no row → 404; the holder is never checked before the lock), then re-check status, event published and `clock_timestamp() < starts_at`, and `transfer_count < 3`, in that order after 404 and 400. Never lock the order, so transfers can't deadlock with refunds (order → tickets). A transfer sets `holder_email`, a new random code, `transfer_count + 1`, and `holder_name` to `null` (amended after the F23 security review: it was the recipient's account name, which let any buyer probe whether an email has an account and learn the name) (`tickets.holder_name` becomes nullable; the length check stays). `tickets.price_cents` is renamed to `price_paid_cents` as a column only; every ticket field the original spec defines stays in responses. `code` is shown only to the current holder and to org owners/staff who can see the event; it is omitted from the transfer response, from the buyer's view of tickets someone else holds, and from webhooks.
- **Consequence:** Concurrent transfer/check-in/refund/transfer resolve on one row lock; the old code simply stops matching (check-in → 404).

## D37. Passing features kept through delta-2

- **Context:** Addendum B changes the wording of R48, R51, R63, R64, R67, R70, R74, R93, R98, R99, R106, R114, R115, R120, R124, R127, R129, R130, R134, R144.
- **Decision (Nate):** F2–F8, F17 and F18 keep `passes: true`: with `fee_cents` and `tax_rate_bps` defaulting to 0, no seated types and no transfers, none of their existing tests contradicts delta-2. New behaviour is tracked under F20 (fees/tax), F21 (promo codes), F22 (seats) and F23 (transfers). Tests of not-yet-passing features (F9–F13) are updated in Phase B where delta-2 changes them (seat column, cancel amounts, `ticket.transferred`).
- **Consequence:** Their tests stay in the Stop hook's scope while the delta is built.

## D38. Event cancel cascade (F12: R69–R73, R213)

- **Context:** cancelling must void, refund, cancel and clear in one step while orders, payments, refunds and check-ins race it.
- **Decision:** one transaction in `src/lib/cancel.ts`, locks in the order event (`FOR NO KEY UPDATE`: a plain `FOR UPDATE` blocks the foreign-key `FOR KEY SHARE` that pay, refund and check-in take on the event when they insert tickets or webhook events under an order or ticket lock, which deadlocked; found in the F12 review) → orders (id order) → tickets → ticket types (id order), the same direction as pay, refunds and order cancel. No org row lock (refunds take it `FOR SHARE`; if the cascade ever needs it, it goes first). Every non-void ticket is voided with reason `event_cancelled` and `refunded_cents = price + fee + tax`. Each paid or partially refunded order becomes `refunded`, with one refund row, one ledger entry and one `order.refunded` `{order, refund}` when it pays money back; free orders get none. Pending orders past their hold are recorded `expired` (what the sweeper would have written), the rest `cancelled`. Waitlists are deleted. `event.cancelled` is emitted last, in the same transaction.
- **Security review (F12/F9/F21):** pay and refund now take the event `FOR SHARE` before the order (lock order event → order → tickets → ticket types, like order create), so a pay can't commit a late waitlist order while the cascade runs; the cascade's second pass also takes late *paid* orders (free promotions), which go through the refund branch.
- **Consequence:** a racing payment either commits first and is refunded, or waits and then finds its order cancelled (409). Ledger: refunded = Σ `refunded_cents`; fee totals exclude cancel-voided tickets (R215). Promo redemptions (F21) and seats (F22) must hook into the pending-order and void branches here.

## D39. Waitlist promotion in the releasing transaction (F9: R97, R116–R123)

- **Context:** released units must go to the waitlist first and never be on public sale while someone waits (R123), one person per unit (R122), with expiry, cancel and refund racing each other and a possible event cancel.
- **Decision:** `promoteWaitlist` (`src/lib/waitlist.ts`) runs inside each releasing transaction (`expireOrders` for the sweeper and lazy expiry, order cancel, refund) while it holds the released ticket types' locks. For each free unit it deletes the first entry and creates a pending 1-ticket order for ORDER_HOLD_SECONDS, priced at promotion time without a promo code (D34); a 0 total makes it paid with its ticket (R121, `order.paid` too). It fires `waitlist.promoted` `{order, ticket_type_id, user_id}`. It does nothing when the event isn't published or has started (SPEC §4 row 537), read after the locks. Joins take the ticket-type lock, so positions (computed as 1 + entries ahead) stay dense. Raising `quantity` is not a release and doesn't promote. Against an event cancel: the cascade re-reads pending orders after taking the ticket-type locks (picking up a promotion that committed meanwhile, `SKIP LOCKED`), and pay rechecks the event after its ticket-type locks and refuses a cancelled event's order (409 `invalid_order_state`).
- **Security review:** a waitlist leave can delete the entry promotion picked; promotion then retries the next entry while any remain, so the unit doesn't go on public sale (R123).
- **Consequence:** no separate promotion worker; promotions are exactly as durable as the release that caused them. `issueTickets` moved to `src/lib/orders.ts` so promotion can reuse it.

## D40. Tickets on `GET /api/me/orders` (R99, R241; supervisor review #20)

- **Context:** Addendum B says `GET /api/me/orders` "still show[s] the buyer every ticket of their order, but without `code` for tickets someone else now holds", but the original R99 list returned plain orders.
- **Decision:** each item is the `order` plus a `tickets` array (same ticket view as `GET /api/orders/{id}`), loaded with one batched query for the page (`order_id = ANY(...)`). `code` is shown only where `lower(holder_email)` equals the caller's email. No per-order staff check: `/me/orders` always hides codes of tickets someone else holds, even for an org owner or staff member who is also the buyer; staff use the org routes. `GET /api/orgs/{orgId}/orders` is unchanged (plain orders; not named by Addendum B and part of the load-tested set).
- **Consequence:** one extra query per page; existing fields unchanged.
