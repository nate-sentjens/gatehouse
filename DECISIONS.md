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

## D4. Tokens and IDs (R7, R31, R36)
- **Decision:** Tokens are opaque and random (≥256 bits), stored hashed, and expire after 24 hours. Logout revokes only the token that was presented. All IDs are UUIDv4.
- **Consequence:** Logout works immediately. IDs carry no information about other resources.

## D5. Timestamps and local times (R6, R56–R59)
- **Decision:** Event times and sales window times are returned as `YYYY-MM-DDTHH:MM:SSZ`. Other timestamps use millisecond precision with `Z`. Local times are accepted with or without seconds and echoed back as `YYYY-MM-DDTHH:MM`. Input with an offset is rejected. A local time that falls in a DST gap is rejected with 400 `invalid_local_time`. A local time that falls in a DST overlap resolves to the earlier instant.
- **Consequence:** Responses are predictable for string comparison in tests.

## D6. Inventory accounting (R67, R68, R82)
- **Decision:** "Sold" means non-void tickets (`valid` + `checked_in`, comps included). "Held" means units in `pending` orders whose `expires_at` has not passed. Every write that changes inventory (order, import, promotion, quantity PATCH, release) takes a row lock on the ticket type, or uses a guarded conditional update, inside a single transaction. Orders snapshot `unit_price_cents`.
- **Consequence:** Overselling cannot happen. Later price changes do not affect refunds of earlier orders.

## D7. Idempotency (R83–R87, R110)
- **Decision:** Keys are scoped per user and per operation: order creation and refunds have separate namespaces. Within an operation, a key stores the path and a normalised body (order lines merged by ticket type and sorted; refund `ticket_ids` sorted). Only 2xx responses are stored, and they are replayed verbatim. Concurrent requests with the same key are serialised, and the second request replays the first one's response. Keys are kept for 48 hours.
- **Consequence:** A failed request doesn't use up its key. Reusing a key only conflicts within the same operation: a different event or order, or a different body, returns 409 `idempotency_conflict`. The same key used for an order and for a refund is two independent requests.

## D8. Order lifecycle (R80, R81, R88–R96)
- **Decision:** A pending order returns `tickets: []`. Tickets are issued on payment, or immediately for free orders. Expiry is applied lazily on every read and write, and a background sweeper releases inventory and promotes from the waitlist. `card_last4` is stored only after a successful payment.
- **Consequence:** Reads never show a `pending` order past `expires_at` as payable.

## D9. Event cancellation cascade (R69–R73, R115)
- **Decision:** Cancellation runs in one transaction. Every non-void ticket is voided. Each affected paid order gets one `refund` ledger entry for the sum of its voided tickets' prices, moves to `refunded`, and fires one `order.refunded`. Pending orders become `cancelled`. Comp tickets are voided with no ledger entry. The waitlist is cleared, and no promotion happens. `event.cancelled` fires last.
- **Consequence:** The ledger invariant in R115 holds after cancellation.

## D10. Waitlist promotion rules (R116–R123)
- **Decision:** Promotion happens only while the event is published and has not started. After the event starts, released inventory is simply released. Promotion runs in the same transaction as the release.
- **Consequence:** No orders are created outside the sales window. This is an open question for the organisers.

## D11. Webhooks (R140–R153)
- **Decision:** Webhooks use a transactional outbox. Each triggering action inserts one row per subscribed webhook in the same database transaction. A worker delivers rows with a 5-second timeout and no redirects, retries 5 times with exponential backoff, and resumes after a restart. At registration, a host that doesn't resolve is accepted; the URL is rejected with 400 only if the host is a literal IP, or resolves to an address, in a blocked range. At delivery, the target IP is resolved and pinned for each attempt, and private, loopback, link-local and metadata ranges (IPv4 and IPv6) are blocked unless the host is in `WEBHOOK_ALLOWED_HOSTS`. A blocked attempt counts as a failure with `status_code: null`. Each event type has a fixed `data` payload (see `SPEC.md` §4), and ticket codes are never included. `order.paid` fires whenever an order becomes paid, including free orders.
- **Consequence:** Each action produces exactly one logical delivery per webhook, even across crashes, and delivery never blocks the request that triggered it.

## D12. CSV handling (R129–R135)
- **Decision:** The import header must contain exactly `email`, `name` and `ticket_type`, in any order. Ticket types are matched by exact name, and a name shared by several ticket types is a row error. The 413 limits are checked before rows are validated. In the export, any cell starting with `=`, `+`, `-`, `@`, a tab or a CR is prefixed with `'`, and fields are quoted per RFC 4180.
- **Consequence:** The export is safe to open in spreadsheet apps.

## D13. Purchased-ticket holder name (R127, R128, R134)
- **Decision:** `holder_name` on a purchased ticket is the buyer's name at the time of purchase.
- **Consequence:** Attendee search and the CSV export work for every ticket, not just imported ones.
