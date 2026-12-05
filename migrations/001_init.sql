-- Gatehouse core schema. Invariants from SPEC.md §3 are enforced here wherever a
-- constraint can express them; the rest are enforced by row locks in the app
-- (see docs/ARCHITECTURE.md "Concurrency").
--
-- Every listable table has `seq bigint generated always as identity`: lists are
-- ordered oldest first by seq (R15), and cursors encode the last seq seen.

-- ---------------------------------------------------------------- users, auth
create table users (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity unique,
  email         text not null check (char_length(email) between 3 and 254),
  name          text not null check (char_length(name) between 1 and 200),
  password_hash text not null,
  created_at    timestamptz not null default now()
);
-- R34: email unique, case-insensitive.
create unique index users_email_lower_key on users (lower(email));

-- Opaque bearer tokens, stored only as SHA-256 hashes (R31, R36).
create table sessions (
  token_hash  bytea primary key,
  user_id     uuid not null references users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz
);
create index sessions_user_idx on sessions (user_id);

-- R37: failed logins per lowercased email, sliding 60 s window.
create table login_failures (
  id           bigint generated always as identity primary key,
  email_lower  text not null,
  created_at   timestamptz not null default now()
);
create index login_failures_email_time_idx on login_failures (email_lower, created_at);

-- ---------------------------------------------------------------- orgs
create table orgs (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity unique,
  name        text not null check (char_length(name) between 1 and 200),
  -- R40: lowercase letters, digits, hyphens, 3–40, unique.
  slug        text not null unique check (slug ~ '^[a-z0-9-]{3,40}$'),
  created_at  timestamptz not null default now()
);

-- R17, R44: exactly one role per (org, user). R47 (last owner) is enforced by
-- locking the org row (SELECT ... FOR UPDATE) around membership changes.
create table memberships (
  org_id      uuid not null references orgs (id) on delete cascade,
  user_id     uuid not null references users (id) on delete cascade,
  seq         bigint generated always as identity unique,
  role        text not null check (role in ('owner', 'staff')),
  created_at  timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user_idx on memberships (user_id, seq);

-- ---------------------------------------------------------------- events
create table events (
  id               uuid primary key default gen_random_uuid(),
  seq              bigint generated always as identity unique,
  org_id           uuid not null references orgs (id) on delete cascade,
  title            text not null check (char_length(title) between 1 and 200),
  description      text not null default '' check (char_length(description) <= 10000),
  timezone         text not null check (char_length(timezone) between 1 and 64),
  starts_at_local  text not null,
  ends_at_local    text not null,
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  status           text not null default 'draft'
                     check (status in ('draft', 'published', 'cancelled')),
  cover_updated_at timestamptz,
  created_at       timestamptz not null default now(),
  cancelled_at     timestamptz,
  -- R60
  constraint events_ends_after_starts check (ends_at > starts_at),
  constraint events_cancelled_at check ((status = 'cancelled') = (cancelled_at is not null))
);
create index events_org_idx on events (org_id, seq);
create index events_published_idx on events (seq) where status = 'published';

-- R136–R138: one cover per event; a new upload replaces the row.
create table event_covers (
  event_id      uuid primary key references events (id) on delete cascade,
  content_type  text not null check (content_type in ('image/png', 'image/jpeg')),
  data          bytea not null check (octet_length(data) <= 5242880),
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- ticket types
-- Inventory counters make overselling impossible at the DB level (R82):
--   sold_count = non-void tickets (valid + checked_in, comps included)
--   held_count = units in pending orders
--   remaining  = quantity - sold_count - held_count   (R67)
-- Lowering quantity below sold + held violates the check (R68).
create table ticket_types (
  id             uuid primary key default gen_random_uuid(),
  seq            bigint generated always as identity unique,
  event_id       uuid not null references events (id) on delete cascade,
  name           text not null check (char_length(name) between 1 and 200),
  price_cents    integer not null check (price_cents between 0 and 100000000),
  quantity       integer not null check (quantity between 1 and 1000000),
  max_per_order  integer not null default 10 check (max_per_order between 1 and 1000),
  sales_start    timestamptz,
  sales_end      timestamptz,
  sold_count     integer not null default 0 check (sold_count >= 0),
  held_count     integer not null default 0 check (held_count >= 0),
  created_at     timestamptz not null default now(),
  constraint ticket_types_window check (sales_start is null or sales_end is null or sales_end > sales_start),
  constraint ticket_types_no_oversell check (sold_count + held_count <= quantity)
);
create index ticket_types_event_idx on ticket_types (event_id, seq);

-- ---------------------------------------------------------------- orders
create table orders (
  id           uuid primary key default gen_random_uuid(),
  seq          bigint generated always as identity unique,
  user_id      uuid not null references users (id),
  event_id     uuid not null references events (id),
  org_id       uuid not null references orgs (id),
  status       text not null check (status in
                 ('pending', 'paid', 'cancelled', 'expired', 'partially_refunded', 'refunded')),
  total_cents  bigint not null check (total_cents >= 0),
  expires_at   timestamptz,
  card_last4   text check (card_last4 ~ '^[0-9]{4}$'),
  -- 'purchase' or 'waitlist' (R120 promotion).
  source       text not null default 'purchase' check (source in ('purchase', 'waitlist')),
  paid_at      timestamptz,
  created_at   timestamptz not null default now(),
  constraint orders_pending_expires check (status <> 'pending' or expires_at is not null)
);
create index orders_user_idx on orders (user_id, seq);
create index orders_org_idx on orders (org_id, seq);
create index orders_event_idx on orders (event_id, seq);
create index orders_pending_expiry_idx on orders (expires_at) where status = 'pending';

-- One line per ticket type (lines are merged, R78). unit_price_cents is a snapshot.
create table order_items (
  order_id          uuid not null references orders (id) on delete cascade,
  ticket_type_id    uuid not null references ticket_types (id),
  quantity          integer not null check (quantity >= 1),
  unit_price_cents  integer not null check (unit_price_cents >= 0),
  primary key (order_id, ticket_type_id)
);
create index order_items_tt_idx on order_items (ticket_type_id);

-- ---------------------------------------------------------------- tickets
create table tickets (
  id              uuid primary key default gen_random_uuid(),
  seq             bigint generated always as identity unique,
  event_id        uuid not null references events (id),
  ticket_type_id  uuid not null references ticket_types (id),
  order_id        uuid references orders (id),  -- null for complimentary (CSV import, R130)
  holder_email    text not null check (char_length(holder_email) between 3 and 254),
  holder_name     text not null check (char_length(holder_name) between 1 and 200),
  -- R102: >= 128 bits of randomness, unique.
  code            text not null unique check (char_length(code) >= 22),
  status          text not null default 'valid' check (status in ('valid', 'void', 'checked_in')),
  price_cents     integer not null check (price_cents >= 0),
  checked_in_at   timestamptz,
  voided_at       timestamptz,
  void_reason     text check (void_reason in ('refund', 'event_cancelled')),
  created_at      timestamptz not null default now(),
  constraint tickets_checked_in_at check (status <> 'checked_in' or checked_in_at is not null),
  constraint tickets_void check ((status = 'void') = (voided_at is not null and void_reason is not null))
);
create index tickets_event_idx on tickets (event_id, seq);
create index tickets_order_idx on tickets (order_id);
create index tickets_holder_email_idx on tickets (lower(holder_email), seq);

-- ---------------------------------------------------------------- refunds and ledger
create table refunds (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity unique,
  order_id      uuid not null references orders (id),
  org_id        uuid not null references orgs (id),
  amount_cents  bigint not null check (amount_cents >= 0),
  reason        text not null default 'refund' check (reason in ('refund', 'event_cancelled')),
  created_at    timestamptz not null default now()
);
create index refunds_order_idx on refunds (order_id);

-- R109/R110: a ticket can be refunded at most once.
create table refund_tickets (
  refund_id  uuid not null references refunds (id),
  ticket_id  uuid not null unique references tickets (id),
  primary key (refund_id, ticket_id)
);

create table ledger_entries (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity unique,
  org_id        uuid not null references orgs (id),
  order_id      uuid not null references orders (id),
  refund_id     uuid references refunds (id),
  type          text not null check (type in ('payment', 'refund')),
  amount_cents  bigint not null check (amount_cents >= 0),
  created_at    timestamptz not null default now(),
  constraint ledger_refund_link check ((type = 'refund') = (refund_id is not null))
);
create index ledger_org_idx on ledger_entries (org_id, seq);
-- R91/R93: at most one payment entry per order, one entry per refund.
create unique index ledger_one_payment_per_order on ledger_entries (order_id) where type = 'payment';
create unique index ledger_one_entry_per_refund on ledger_entries (refund_id) where refund_id is not null;

-- R113: ledger entries are append-only.
create function ledger_entries_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'ledger_entries is append-only';
end;
$$;
create trigger ledger_entries_no_update_delete
  before update or delete on ledger_entries
  for each row execute function ledger_entries_append_only();

-- ---------------------------------------------------------------- idempotency
-- R83–R87, R110: keys scoped per (user, operation). The row is inserted in the
-- same transaction as the work, so a concurrent duplicate blocks on the primary
-- key until the first commits (then replays) or rolls back (then proceeds).
create table idempotency_keys (
  user_id          uuid not null references users (id) on delete cascade,
  operation        text not null check (operation in ('order_create', 'refund')),
  key              text not null check (key ~ '^[\x20-\x7E]{1,255}$'),
  fingerprint      text not null,
  response_status  integer,
  response_body    jsonb,
  created_at       timestamptz not null default now(),
  primary key (user_id, operation, key)
);
create index idempotency_keys_created_idx on idempotency_keys (created_at);

-- ---------------------------------------------------------------- waitlist
-- R116/R117: one entry per (ticket type, user); position = rank by seq.
create table waitlist_entries (
  ticket_type_id  uuid not null references ticket_types (id) on delete cascade,
  user_id         uuid not null references users (id) on delete cascade,
  seq             bigint generated always as identity unique,
  created_at      timestamptz not null default now(),
  primary key (ticket_type_id, user_id)
);
create index waitlist_tt_seq_idx on waitlist_entries (ticket_type_id, seq);

-- ---------------------------------------------------------------- webhooks
create table webhooks (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity unique,
  org_id      uuid not null references orgs (id) on delete cascade,
  url         text not null check (char_length(url) between 1 and 2048),
  events      text[] not null check (
                cardinality(events) >= 1 and
                events <@ array['order.paid', 'order.refunded', 'ticket.checked_in',
                                'waitlist.promoted', 'event.cancelled']::text[]),
  -- Needed in plaintext to sign deliveries (R147); never returned after creation.
  secret      text not null,
  created_at  timestamptz not null default now()
);
create index webhooks_org_idx on webhooks (org_id, seq);

-- Transactional outbox: one row per triggering action (R145: id stable across retries).
create table webhook_events (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  type        text not null check (type in ('order.paid', 'order.refunded', 'ticket.checked_in',
                                            'waitlist.promoted', 'event.cancelled')),
  data        jsonb not null,
  created_at  timestamptz not null default now()
);

-- R150: exactly one logical delivery per (event, webhook).
create table webhook_deliveries (
  id               uuid primary key default gen_random_uuid(),
  webhook_id       uuid not null references webhooks (id) on delete cascade,
  event_id         uuid not null references webhook_events (id) on delete cascade,
  state            text not null default 'pending' check (state in ('pending', 'succeeded', 'failed')),
  attempts         integer not null default 0 check (attempts between 0 and 5),
  next_attempt_at  timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  unique (webhook_id, event_id)
);
create index webhook_deliveries_due_idx on webhook_deliveries (next_attempt_at) where state = 'pending';

-- R143: one row per HTTP attempt.
create table webhook_attempts (
  id           uuid primary key default gen_random_uuid(),
  seq          bigint generated always as identity unique,
  delivery_id  uuid not null references webhook_deliveries (id) on delete cascade,
  webhook_id   uuid not null references webhooks (id) on delete cascade,
  attempt      integer not null check (attempt between 1 and 5),
  status_code  integer,
  error        text,
  created_at   timestamptz not null default now(),
  unique (delivery_id, attempt)
);
create index webhook_attempts_webhook_idx on webhook_attempts (webhook_id, seq);
