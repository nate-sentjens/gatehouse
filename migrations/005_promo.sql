-- F21 promo codes (delta-2: R188–R202; D33 as amended by review #10).
create table promo_codes (
  id               uuid primary key default gen_random_uuid(),
  seq              bigint generated always as identity unique,
  event_id         uuid not null references events (id) on delete cascade,
  -- Stored in upper case; matched in upper case (R191).
  code             text not null check (code ~ '^[A-Z0-9-]{4,32}$'),
  discount_type    text not null check (discount_type in ('percent', 'amount')),
  discount_value   integer not null check (
                     discount_value >= 1 and (discount_type = 'amount' or discount_value <= 100)),
  max_redemptions  integer check (max_redemptions >= 1),
  -- Empty means every ticket type of the event (R193).
  ticket_type_ids  uuid[] not null default '{}',
  starts_at        timestamptz,
  ends_at          timestamptz,
  active           boolean not null default true,
  -- R199, R200: live redemptions; only moved under this row's lock.
  redemptions      integer not null default 0,
  created_at       timestamptz not null default now(),
  constraint promo_codes_event_code_key unique (event_id, code),
  constraint promo_codes_window check (starts_at is null or ends_at is null or ends_at > starts_at),
  constraint promo_codes_within_max check (
    redemptions >= 0 and (max_redemptions is null or redemptions <= max_redemptions))
);
create index promo_codes_event_idx on promo_codes (event_id, seq);

-- A row exists only while its order is live (pending, or paid at any point):
-- release deletes it, so a plain unique key means one live redemption per
-- (code, user) (R198, R200). Refunds never delete (R199).
create table promo_redemptions (
  promo_code_id  uuid not null references promo_codes (id) on delete cascade,
  user_id        uuid not null references users (id) on delete cascade,
  order_id       uuid not null unique references orders (id) on delete cascade,
  created_at     timestamptz not null default now(),
  constraint promo_redemptions_one_per_user unique (promo_code_id, user_id)
);
