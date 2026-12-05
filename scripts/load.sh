#!/usr/bin/env bash
# Load smoke test: k6 (via Docker) runs load/smoke.js against APP_URL.
# Thresholds live in load/smoke.js (failure rate < 1%, no 5xx, p95 bound).
# The stack must be up: docker compose up -d --wait
set -uo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 1
# shellcheck source=/dev/null
source .harness/commands.env
K6="grafana/k6:2.4.0"
# Inside the k6 container, localhost is the container itself. On macOS/Windows
# Docker Desktop, host.docker.internal reaches the host; on Linux add host-gateway.
TARGET="${APP_URL/localhost/host.docker.internal}"
TARGET="${TARGET/127.0.0.1/host.docker.internal}"
if ! curl -sS -m 3 -o /dev/null "$APP_URL"; then
  echo "FAIL: $APP_URL not reachable; run docker compose up -d --wait first"; exit 1
fi
# R154 dataset (one org, 100 events, 10,000 tickets, 5,000 ledger entries); no-op once seeded.
scripts/load-seed.sh || { echo "FAIL: load seed"; exit 1; }
echo "== k6 R154 load against $TARGET (${DURATION:-40s})"
docker run --rm -i --add-host=host.docker.internal:host-gateway \
  -e BASE_URL="$TARGET" -e DURATION="${DURATION:-40s}" \
  -v "$ROOT/load:/load:ro" "$K6" run --quiet /load/smoke.js
