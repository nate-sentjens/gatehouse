-- delta-2 (Addendum B), F20 part: fees, tax and per-ticket price snapshots.
-- Additive except one column rename (tickets.price_cents → price_paid_cents);
-- promo codes (F21) and seats (F22) add their own migrations.

-- R204: tax rate per event, R203: service fee per ticket type.
alter table events add column tax_rate_bps integer not null default 0
  constraint events_tax_rate_bps check (tax_rate_bps between 0 and 2500);
alter table ticket_types add column fee_cents integer not null default 0
  constraint ticket_types_fee_cents check (fee_cents between 0 and 100000000);

-- R205, R209 (D34): the price snapshot is taken per order line at creation;
-- every ticket of a line costs the same. Tickets copy it at payment.
alter table order_items
  add column unit_discount_cents integer not null default 0
    constraint order_items_unit_discount check (unit_discount_cents between 0 and unit_price_cents),
  add column unit_fee_cents integer not null default 0
    constraint order_items_unit_fee check (unit_fee_cents >= 0),
  add column unit_tax_cents integer not null default 0
    constraint order_items_unit_tax check (unit_tax_cents >= 0);

-- R205, R214: what each ticket cost and, once void, what was paid back.
alter table tickets rename column price_cents to price_paid_cents;
alter table tickets rename constraint tickets_price_cents_check to tickets_price_paid_cents_check;
alter table tickets
  add column fee_cents integer not null default 0 constraint tickets_fee_cents check (fee_cents >= 0),
  add column tax_cents integer not null default 0 constraint tickets_tax_cents check (tax_cents >= 0),
  add column refunded_cents integer constraint tickets_refunded_cents check (refunded_cents >= 0);
update tickets set refunded_cents = price_paid_cents where status = 'void';
alter table tickets add constraint tickets_refunded_when_void
  check ((status = 'void') = (refunded_cents is not null));

-- D36 (Nate): a transfer to an email with no account leaves holder_name null;
-- the 1–200 length check still applies to non-null names.
alter table tickets alter column holder_name drop not null;

-- R240, R144: ticket.transferred is a webhook event type.
alter table webhooks drop constraint webhooks_events_check;
alter table webhooks add constraint webhooks_events_check check (
  cardinality(events) >= 1 and
  events <@ array['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted',
                  'event.cancelled', 'ticket.transferred']::text[]);
alter table webhook_events drop constraint webhook_events_type_check;
alter table webhook_events add constraint webhook_events_type_check check (
  type in ('order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted',
           'event.cancelled', 'ticket.transferred'));
