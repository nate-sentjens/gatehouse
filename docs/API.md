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
| POST   | `/api/auth/register`                                     | none                | 501                          |
| POST   | `/api/auth/login`                                        | none                | 501                          |
| POST   | `/api/auth/logout`                                       | bearer              | 501                          |
| GET    | `/api/me`                                                | bearer              | 501                          |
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
