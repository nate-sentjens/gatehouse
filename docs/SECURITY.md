# Security

How Gatehouse is protected, how it was tested, and what is still open. The
decisions it cites are in `DECISIONS.md` (D-numbers). Requirement ids
(R-numbers) are in `SPEC.md`.

## Threat model

| Actor                | Can                                                                                                                   | Must never                                                                                                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anonymous            | Register, log in, read published events, ticket types, seat maps and covers                                           | Read drafts, org data, orders or tickets; learn which emails have accounts beyond what register's 409 `email_taken` tells (R4)                                                                           |
| Buyer                | Create, pay and cancel their own orders; see their own orders and tickets; transfer tickets they hold; join waitlists | Read or change another user's order or ticket; see a code for a ticket someone else now holds (R241); pay less than the price; redeem a promo code twice or past its cap; hold a seat someone else holds |
| Staff                | Run events, ticket types, promo codes, check-in, attendees and CSV for their org                                      | Touch another org (always 404); refund; read the ledger; manage members                                                                                                                                  |
| Team staff (delta-1) | The same, but only for events their teams cover                                                                       | See or change an event outside their teams (404 on every route, D25)                                                                                                                                     |
| Team lead            | Also refund and read the ledger for events they lead; lead-scoped webhooks                                            | Act outside the subtree they lead (D27, D28)                                                                                                                                                             |
| Owner                | Everything in their org, incl. members, refunds, ledger and org-wide webhooks                                         | Anything in another org                                                                                                                                                                                  |
| Outside network      | Receive webhook deliveries; send requests                                                                             | Make the server call internal addresses (SSRF), exhaust memory or the DB, read stack traces or SQL                                                                                                       |

## Controls

| Area             | Control                                                                                                                                                                                                                              | Where                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Authentication   | Opaque random bearer tokens (hashed at rest, 24 h, revoked on logout); argon2id passwords; per-email login lockout after 10 failures (429), counted under concurrency                                                                | D3, D4; `src/http/auth.ts`, `src/routes/auth.ts` |
| Tenant isolation | Every org route resolves the org through the caller's membership; another org's resource is 404, never 403; a malformed id is 404                                                                                                    | D18, D19                                         |
| Teams            | One event-access predicate (recursive CTE) used by every event route; membership changes and event moves serialise on the org row; refunds and imports decide again under that lock                                                  | D25, D26, D30; `src/lib/access.ts`               |
| Input            | Strict schemas (unknown fields 400), length and range caps, NUL rejected in JSON, RFC 4180 CSV with per-row errors, 1 MB JSON body, per-route upload caps                                                                            | D1, D15, D24                                     |
| Injection        | Parameterised SQL only; `ILIKE` patterns escaped; CSV export cells starting `= + - @ tab CR` are prefixed with `'`                                                                                                                   | D12; `src/lib/csv.ts`                            |
| Errors           | One error shape; database errors map to 400/409 by SQLSTATE and constraint name; anything else is a generic 500 with no stack or SQL; overload is 503                                                                                | D19, D21; `src/http/errors.ts`                   |
| Money            | Prices are snapshotted per line; refunds lock order → tickets → ticket types and a unique `refund_tickets.ticket_id` makes each ticket refundable once; ledger amounts come from void tickets                                        | D23, D34                                         |
| Concurrency      | Inventory, seats and promo caps are enforced by row locks in one global order plus DB constraints (no oversell, one redemption per user, unique seat holds); idempotency keys are per user and bound to a body fingerprint           | D6, D7, D17, D33, D35                            |
| Ticket codes     | Codes are shown only to the current holder and org staff; a transfer issues a new code; webhook payloads never carry codes                                                                                                           | D36, D40                                         |
| Webhooks (SSRF)  | http(s) only; literal or resolved private, loopback, link-local, CGNAT, metadata and IPv6 equivalents blocked at create; at delivery the address is resolved, checked and pinned per attempt, no redirects, 5 s timeout; per-org cap | D11; `src/lib/ssrf.ts`                           |
| Covers           | Content sniffed from magic bytes (PNG and JPEG only), stored with that type, served with `nosniff`                                                                                                                                   | `src/lib/images.ts`, `src/routes/covers.ts`      |
| Secrets          | No secrets in the repo (gitleaks in `scripts/security.sh`); credentials, tokens and `Idempotency-Key` redacted from logs                                                                                                             | R155, R156                                       |

## Earlier review passes

The `security-reviewer` subagent ran on the last few commits every two or three
slices. Its fixes:

| Pass            | Fixed                                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| After F8        | Order unit cap, refund access checked before replay, pruning of old keys and sessions (D24)                                                                                                                |
| Teams (F17–F19) | Refund and event-create access re-checked under the org lock (`84cc5d2`)                                                                                                                                   |
| Webhooks (F11)  | Per-org cap, c-ares DNS, IPv6 ranges, creator checks (`06d1cd1`)                                                                                                                                           |
| F12/F9/F21      | Cancel vs pay: pay and refund lock the event first, the cascade refunds late-paid orders; promotion skips a left entry (`6cebc02`, D38, D39)                                                               |
| F23, F10, F1    | Holder-name probe after transfer, NUL in JSON, cover upload lock, multipart and deep-JSON 500s (`73d30df`, `b0df930`)                                                                                      |
| F13             | CSV export streamed, import size and row limits enforced early, import access re-checked (`ea4680b`)                                                                                                       |
| F22             | No high findings. Two lows: seat labels looked up before `max_per_order` (fixed in `d691246`: count limits first); the seat map vs ordering gap while an expired hold's order is locked (accepted, README) |

## Red team (2026-12-05)

Three agents attacked a separate copy of the stack at `62482c8` (its own
compose project and port, torn down afterwards), reading the code to aim
their attacks. A second round on a fresh database added targets from the
supervisor session.

**Attacked and held**

- **Access control (A):**
  - **Cross-org with real ids:** another org's orders (read, pay, cancel), org, events, ticket types, ledger, members, webhooks, attendees and CSV export all returned 404.
  - **Tickets:** a ticket is readable only by its holder. Strangers, the other org and the ex-holder after a transfer get 404 on both read and transfer.
  - **Team-hidden staff (round 2):** a staff member whose team doesn't cover the event got 404, never 403, on promo create/list/PATCH, cover upload, CSV import and export, and the attendee list.
  - **Unpublished events (round 2):** the seat map and public cover of a draft or cancelled event are 404.
  - **Cursors (round 2):** each cursor is HMAC-signed and bound to its list and org. Replaying one on another org or another list got 400. Another lead in the same org can replay it, but every query re-applies that caller's own visibility filter, so the result can't widen. This last point was confirmed by reading the code, not by a request.
  - **Auth:** a token is rejected after logout. The login lockout can't be bypassed by changing the email's case. Unknown-email and wrong-password logins get the same 401.
- **Input and network (B):**
  - **Webhook SSRF at registration:** decimal, octal and hex IPv4; `0.0.0.0`; `[::]`/`[::1]`; IPv4-mapped, IPv4-compatible and NAT64 IPv6; ULA, CGNAT and metadata IPs; `localhost.` and `*.localhost.`; names that resolve to private addresses (`*.nip.io`, `localtest.me`, `host.docker.internal`, compose service names); userinfo. All got 400.
  - **Webhook delivery (from the code):** each attempt connects to the address resolved and checked for it, so DNS rebinding fails; redirects are never followed.
  - **Covers:** an SVG sent as PNG gets 400 `unsupported_media_type`. A PNG/HTML polyglot is served as `image/png` with `nosniff`. 6 MB gets 413.
  - **CSV:** formula prefixes are escaped in every free-text field. An unterminated 1 MB quote gets 400. A NUL in a cell is a row error.
  - **SQL injection:** none worked through `q`, cursors, `limit` or path ids.
  - **DoS:** 20,000-deep JSON, a 3 MB body, 10k-item arrays and 100 KB emails all get clean 400/413.
  - **Error bodies:** every error came back in the spec shape, with no stack traces or SQL.
  - **Webhook errors (round 2):** failed deliveries to an unresolvable name and to closed ports store Node's error text in the database, but no API response returns it. The attempts view lists only status codes.
- **Money and logic (C):**
  - **Refunds:** 20 concurrent refunds with overlapping tickets covered each ticket exactly once, and the ledger balanced (gross 7,500 = refunded 7,500).
  - **Quantities and prices:** bad values got 400. The largest allowed order (2 × 10¹¹ cents) paid correctly.
  - **Promo codes:** 25 concurrent orders against a cap of 3 gave exactly 3 redemptions. One user's 8 concurrent orders with the same code gave 1 redemption.
  - **Idempotency keys** are per user and bound to the body.
  - **Seats:** 21 overlapping orders using `A1`/`a1` case variants never held a seat twice, and there were no 500s.
  - **Transfers:** in transfer vs transfer, refund and check-in races, exactly one action wins. After a transfer, the new code never shows up in the buyer's views.
  - **Waitlist:** a duplicate join gets 409.
  - **Comp tickets and event cancel (round 2):** three CSV-imported comp tickets (one checked in, one transferred) were voided with `refunded_cents` 0, with no refund rows and no ledger entries.
  - **Partial refund then cancel (round 2):** tax 13 %, a fee and a 15 % promo; transfer one of two tickets and refund it. That ticket got back `price_paid + tax` (2,541, no fee). The event cancel then refunded only the other ticket, fee included (2,874). The ledger balanced at gross 5,748, refunded 5,415, net 333 (the one kept fee).

**Not covered in the time box:** webhook payload contents and the check-in vs refund race. The locked contract suite covers both (F11, F12).

**Results**

| Finding                                                                                                                                                                                                                              | Severity | Outcome                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Critical or high                                                                                                                                                                                                                     | –        | None found                                                                                                                                                           |
| `GET /api/me/tickets` never returned `code`, even to the holder: the page mapper passed the array index to `ticketView` as its options. A functional bug, not a leak: holders could still read the code from `GET /api/tickets/{id}` | MED      | Fixed in `48e513e`: the route passes no options, and `ticketView` hides the code only for an explicit `code: false`. Unit test added                                 |
| Webhook URL `http://metadata.google.internal./` (trailing dot) is accepted at registration; SPEC lists the name as blocked                                                                                                           | LOW      | Fixed in `d691246`: trailing dots are stripped from the host (and from `WEBHOOK_ALLOWED_HOSTS`) before every name check, so `localhost.` is rejected too. Unit tests |
| Documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) are not blocked; SPEC says "reserved"                                                                                                            | LOW      | Fixed in `d691246`: added to the blocklists. Unit tests                                                                                                              |
| Webhook delivery errors are stored with Node's raw text (`webhook_attempts.error`)                                                                                                                                                   | Note     | Accepted: no API response returns it (checked in round 2). Storing a fixed code instead would also keep it out of database dumps                                     |
| A promo `amount` above 100,000,000 cents gets 400; SPEC only says "at least 1"                                                                                                                                                       | LOW      | Fixed in `d691246`: the cap is now 2,147,483,647 (the column limit)                                                                                                  |
