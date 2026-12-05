-- R154 load dataset: one org with 100 published events, 5,000 paid orders,
-- 10,000 tickets and 5,000 payment ledger entries. Run by scripts/load-seed.sh
-- with psql variables :org, :buyer, :buyer_email, :buyer_name. Counters
-- (sold_count) match the tickets, so the SPEC §3 invariants hold for the data.
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO events (org_id, title, description, timezone, starts_at_local, ends_at_local,
                    starts_at, ends_at, status)
SELECT :'org', 'Load event ' || g, 'R154 load dataset', 'UTC',
       '2030-01-01T10:00', '2030-01-01T12:00',
       '2030-01-01T10:00:00Z', '2030-01-01T12:00:00Z', 'published'
  FROM generate_series(1, 100) g;

-- One ticket type per event; 50 orders x 2 tickets = 100 sold per type.
INSERT INTO ticket_types (event_id, name, price_cents, quantity, max_per_order, sold_count)
SELECT e.id, 'General', 1000, 1000000, 10, 100 FROM events e WHERE e.org_id = :'org';

CREATE TEMP TABLE seed_orders ON COMMIT DROP AS
SELECT gen_random_uuid() AS id, t.event_id, t.id AS tt
  FROM ticket_types t JOIN events e ON e.id = t.event_id, generate_series(1, 50)
 WHERE e.org_id = :'org';

INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, card_last4, paid_at)
SELECT s.id, :'buyer', s.event_id, :'org', 'paid', 2000, '4242', now() FROM seed_orders s;

INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
SELECT s.id, s.tt, 2, 1000 FROM seed_orders s;

INSERT INTO tickets (event_id, ticket_type_id, order_id, holder_email, holder_name, code, price_paid_cents)
SELECT s.event_id, s.tt, s.id, :'buyer_email', :'buyer_name',
       md5(random()::text || clock_timestamp()::text || n) || md5(random()::text || n), 1000
  FROM seed_orders s, generate_series(1, 2) n;

INSERT INTO ledger_entries (org_id, order_id, type, amount_cents)
SELECT :'org', s.id, 'payment', 2000 FROM seed_orders s;

COMMIT;
ANALYZE;
