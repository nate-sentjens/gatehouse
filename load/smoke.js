// R154 load test. Run via scripts/load.sh (k6 in Docker), which seeds the
// dataset first (scripts/load-seed.sh: one org with 100 events, 10,000
// tickets, 5,000 ledger entries). 50 concurrent clients hit the public event
// list and detail, order detail, the org order list, the ledger and order
// creation on one ticket type, plus the attendee list (F10). Lists use the
// default limit. Thresholds: p95 < 500 ms per endpoint, no 5xx.
import http from "k6/http";
import { check, fail } from "k6";

const BASE = __ENV.BASE_URL || "http://host.docker.internal:8080";
const API = `${BASE}/api`;
const SLUG = "load-r154";
const PASSWORD = "load-test-password";

const ENDPOINTS = [
  "events_list",
  "event_detail",
  "order_detail",
  "org_orders",
  "ledger",
  "attendees",
  "order_create",
];

const thresholds = {
  http_req_failed: ["rate<0.01"],
  "checks{check:no_5xx}": ["rate==1"],
};
for (const name of ENDPOINTS) thresholds[`http_req_duration{name:${name}}`] = ["p(95)<500"];

export const options = {
  scenarios: {
    clients: {
      executor: "ramping-vus",
      startVUs: 1,
      stages: [
        { duration: "10s", target: 50 },
        { duration: __ENV.DURATION || "40s", target: 50 },
        { duration: "5s", target: 0 },
      ],
    },
  },
  thresholds,
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

function login(email) {
  const res = http.post(`${API}/auth/login`, JSON.stringify({ email, password: PASSWORD }), {
    headers: { "content-type": "application/json" },
  });
  if (res.status !== 200) fail(`login ${email}: ${res.status}`);
  return res.json("token");
}

const auth = (token) => ({ authorization: `Bearer ${token}` });

export function setup() {
  const owner = login("load-owner@example.com");
  const buyer = login("load-buyer@example.com");
  const orgs = http.get(`${API}/orgs?limit=100`, { headers: auth(owner) }).json("items");
  const org = orgs.find((o) => o.slug === SLUG);
  if (!org) fail("load org not seeded; run scripts/load-seed.sh");
  const events = http.get(`${API}/events?org=${SLUG}`).json("items");
  const detail = http.get(`${API}/events/${events[0].id}`).json();
  const orders = http.get(`${API}/me/orders`, { headers: auth(buyer) }).json("items");
  return {
    owner,
    buyer,
    orgId: org.id,
    eventIds: events.map((e) => e.id),
    target: { eventId: detail.event.id, ttId: detail.ticket_types[0].id },
    orderIds: orders.map((o) => o.id),
  };
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function hit(res, name, ok) {
  check(res, { no_5xx: (r) => r.status < 500 }, { check: "no_5xx" });
  check(res, { [`${name} ${ok}`]: (r) => r.status === ok });
}

export default function (d) {
  const json = { "content-type": "application/json" };
  hit(http.get(`${API}/events`, { tags: { name: "events_list" } }), "events_list", 200);
  hit(
    http.get(`${API}/events/${pick(d.eventIds)}`, { tags: { name: "event_detail" } }),
    "event_detail",
    200,
  );
  hit(
    http.get(`${API}/orders/${pick(d.orderIds)}`, {
      headers: auth(d.buyer),
      tags: { name: "order_detail" },
    }),
    "order_detail",
    200,
  );
  hit(
    http.get(`${API}/orgs/${d.orgId}/orders`, {
      headers: auth(d.owner),
      tags: { name: "org_orders" },
    }),
    "org_orders",
    200,
  );
  hit(
    http.get(`${API}/orgs/${d.orgId}/ledger`, { headers: auth(d.owner), tags: { name: "ledger" } }),
    "ledger",
    200,
  );
  hit(
    http.get(`${API}/orgs/${d.orgId}/events/${pick(d.eventIds)}/attendees`, {
      headers: auth(d.owner),
      tags: { name: "attendees" },
    }),
    "attendees",
    200,
  );
  const key = `load-${__VU}-${__ITER}-${Math.random().toString(36).slice(2)}`;
  hit(
    http.post(
      `${API}/events/${d.target.eventId}/orders`,
      JSON.stringify({ items: [{ ticket_type_id: d.target.ttId, quantity: 1 }] }),
      {
        headers: { ...json, ...auth(d.buyer), "idempotency-key": key },
        tags: { name: "order_create" },
      },
    ),
    "order_create",
    201,
  );
}
