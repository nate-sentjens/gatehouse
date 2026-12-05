#!/usr/bin/env bash
# Seed the R154 load dataset (load/seed.sql) once per database. The owner and
# buyer are registered through the API (so passwords are hashed by the app);
# bulk rows go in through psql. Re-running is a no-op once the org exists.
# Credentials are local load-test values, not secrets.
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
# shellcheck source=/dev/null
source .harness/commands.env
API="${APP_URL}/api"
SLUG="load-r154"
PASSWORD="load-test-password"
OWNER_EMAIL="load-owner@example.com"
BUYER_EMAIL="load-buyer@example.com"

json() { python3 -c "import json,sys; print(json.load(sys.stdin)$1)"; }

if [[ "$(curl -fsS "$API/events?org=$SLUG&limit=1" | json "['items'].__len__()")" != "0" ]]; then
  echo "load seed: org $SLUG already seeded"; exit 0
fi

account() { # email name -> token (register, or log in if it exists)
  local body="{\"email\":\"$1\",\"password\":\"$PASSWORD\",\"name\":\"$2\"}"
  curl -sS -X POST "$API/auth/register" -H 'content-type: application/json' -d "$body" >/dev/null
  curl -fsS -X POST "$API/auth/login" -H 'content-type: application/json' \
    -d "{\"email\":\"$1\",\"password\":\"$PASSWORD\"}" | json "['token']"
}
OWNER_TOKEN="$(account "$OWNER_EMAIL" "Load Owner")"
BUYER_TOKEN="$(account "$BUYER_EMAIL" "Load Buyer")"
BUYER_ID="$(curl -fsS "$API/me" -H "authorization: Bearer $BUYER_TOKEN" | json "['user']['id']")"
ORG_ID="$(curl -sS -X POST "$API/orgs" -H 'content-type: application/json' \
  -H "authorization: Bearer $OWNER_TOKEN" -d "{\"name\":\"Load test org\",\"slug\":\"$SLUG\"}" |
  json "['org']['id']")"

echo "load seed: org $ORG_ID; inserting 100 events, 5,000 orders, 10,000 tickets, 5,000 ledger entries"
docker compose exec -T db psql -U gatehouse -d gatehouse -q \
  -v org="$ORG_ID" -v buyer="$BUYER_ID" -v buyer_email="$BUYER_EMAIL" -v buyer_name="Load Buyer" \
  < load/seed.sql
echo "load seed: done"
