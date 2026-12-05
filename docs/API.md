# API (as built)

The base URL is `http://localhost:8080/api`. Requests and responses are JSON
unless a route says otherwise, and authenticated routes need
`Authorization: Bearer <token>`. Every error has the body
`{"error": {"code": "...", "message": "..."}}`; on 400 `validation_error` it
may also include `details: [{path, message}]`. List routes take `?limit=`
(default 50, max 100) and `?cursor=`, and return
`{"items": [...], "next_cursor": string | null}`, oldest first.

The **Status** column tracks the build. `501` means a stub that returns
501 `not_implemented`. The contract for each route is in `SPEC.md` §2.1.

| Method | Path                                                     | Auth                | Status                       |
| ------ | -------------------------------------------------------- | ------------------- | ---------------------------- |
| GET    | `/api/health`                                            | none                | built: `200 {"status":"ok"}` |
| POST   | `/api/auth/register`                                     | none                | built: `201 {user, token}`   |
| POST   | `/api/auth/login`                                        | none                | built: `200 {user, token}`   |
| POST   | `/api/auth/logout`                                       | bearer              | built: `204`                 |
| GET    | `/api/me`                                                | bearer              | built: `200 {user}`          |
| POST   | `/api/orgs`                                              | bearer              | 501                          |
| GET    | `/api/orgs`                                              | bearer              | 501                          |
| GET    | `/api/orgs/{orgId}`                                      | member              | 501                          |
| GET    | `/api/orgs/{orgId}/members`                              | member              | 501                          |
| POST   | `/api/orgs/{orgId}/members`                              | owner               | 501                          |
| PATCH  | `/api/orgs/{orgId}/members/{userId}`                     | owner               | 501                          |
| DELETE | `/api/orgs/{orgId}/members/{userId}`                     | owner               | 501                          |
| POST   | `/api/orgs/{orgId}/events`                               | owner, staff        | 501                          |
| GET    | `/api/orgs/{orgId}/events`                               | member              | 501                          |
| GET    | `/api/orgs/{orgId}/events/{eventId}`                     | member              | 501                          |
| PATCH  | `/api/orgs/{orgId}/events/{eventId}`                     | owner, staff        | 501                          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/publish`             | owner, staff        | 501                          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/cancel`              | owner               | 501                          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/ticket-types`        | owner, staff        | 501                          |
| PATCH  | `/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}` | owner, staff        | 501                          |
| GET    | `/api/events`                                            | none                | 501                          |
| GET    | `/api/events/{eventId}`                                  | none                | 501                          |
| POST   | `/api/events/{eventId}/orders`                           | bearer              | 501                          |
| POST   | `/api/orders/{orderId}/pay`                              | buyer               | 501                          |
| POST   | `/api/orders/{orderId}/cancel`                           | buyer               | 501                          |
| GET    | `/api/orders/{orderId}`                                  | buyer, owner, staff | 501                          |
| GET    | `/api/me/orders`                                         | bearer              | 501                          |
| GET    | `/api/me/tickets`                                        | bearer              | 501                          |
| GET    | `/api/orgs/{orgId}/orders`                               | owner, staff        | 501                          |
| POST   | `/api/orgs/{orgId}/orders/{orderId}/refunds`             | owner               | 501                          |
| GET    | `/api/orgs/{orgId}/ledger`                               | owner               | 501                          |
| POST   | `/api/events/{eventId}/ticket-types/{ttId}/waitlist`     | bearer              | 501                          |
| DELETE | `/api/events/{eventId}/ticket-types/{ttId}/waitlist`     | bearer              | 501                          |
| GET    | `/api/events/{eventId}/ticket-types/{ttId}/waitlist/me`  | bearer              | 501                          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/check-in`            | owner, staff        | 501                          |
| GET    | `/api/orgs/{orgId}/events/{eventId}/attendees`           | owner, staff        | 501                          |
| POST   | `/api/orgs/{orgId}/events/{eventId}/attendees/import`    | owner, staff        | 501                          |
| GET    | `/api/orgs/{orgId}/events/{eventId}/attendees.csv`       | owner, staff        | 501                          |
| PUT    | `/api/orgs/{orgId}/events/{eventId}/cover`               | owner, staff        | 501                          |
| GET    | `/api/events/{eventId}/cover`                            | none                | 501                          |
| POST   | `/api/orgs/{orgId}/webhooks`                             | owner               | 501                          |
| GET    | `/api/orgs/{orgId}/webhooks`                             | owner               | 501                          |
| DELETE | `/api/orgs/{orgId}/webhooks/{webhookId}`                 | owner               | 501                          |
| GET    | `/api/orgs/{orgId}/webhooks/{webhookId}/deliveries`      | owner               | 501                          |

## Auth (F2: R29–R38)

`user` is `{id, email, name, created_at}`. It never includes a password hash or token. `email` is returned as registered.

- `POST /api/auth/register` `{email, password, name}` → `201 {user, token}`.
  `email` must contain one `@` with no whitespace and be at most 254 characters. `password` must be 10–1024 characters. `name` must be 1–200 characters after trimming. Unknown fields → 400 `validation_error`. An email already registered, compared case-insensitively, → 409 `email_taken`.
- `POST /api/auth/login` `{email, password}` → `200 {user, token}`. The email lookup is case-insensitive.
  A wrong password and an unknown email both return 401 `unauthenticated` with the message `Invalid email or password`. After 10 failures for one email within 60 s, every attempt returns 429 `rate_limited` until the oldest failure leaves the window, even with the right password (DECISIONS D3). Each login issues a new token. Earlier tokens stay valid.
- `POST /api/auth/logout` → `204` with no body. It revokes only the token presented.
- `GET /api/me` → `200 {user}`.

Tokens are 256-bit random base64url strings. The server stores only their SHA-256 hash, and they expire after 24 hours. A missing, malformed, unknown, expired or revoked token → 401 `unauthenticated`.
