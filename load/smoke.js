// k6 load smoke test. Run via scripts/load.sh (k6 in Docker).
// On the day, fill ENDPOINTS / setup() from SPEC.md: the core read and write
// paths, using a user created in setup(). Keep it a smoke test, not a benchmark.
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://host.docker.internal:8080";

// ENDPOINTS: fill from SPEC.md. `path` may use values returned by setup().
const ENDPOINTS = [
  { method: "GET", path: "/health", auth: false },
  // { method: "GET",  path: "/lists", auth: true },
  // { method: "POST", path: "/lists", auth: true, body: () => ({ title: `t${Math.random()}` }) },
];

export const options = {
  scenarios: {
    ramp: {
      executor: "ramping-vus",
      startVUs: 1,
      stages: [
        { duration: "10s", target: 20 },
        { duration: __ENV.DURATION || "40s", target: 20 },
        { duration: "5s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{expected_response:true}": ["p(95)<500"],
    "checks{check:no_5xx}": ["rate==1"],
  },
};

// setup(): register + log in one user per run, return { token, ... }.
export function setup() {
  return { token: null };
}

export default function (data) {
  for (const e of ENDPOINTS) {
    const headers = { "content-type": "application/json" };
    if (e.auth && data.token) headers.authorization = `Bearer ${data.token}`;
    const body = e.body ? JSON.stringify(e.body(data)) : null;
    const res = http.request(e.method, BASE + e.path, body, { headers });
    check(res, { no_5xx: (r) => r.status < 500 }, { check: "no_5xx" });
  }
}
