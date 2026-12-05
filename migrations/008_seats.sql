-- F22 (delta-2: R217–R230, D35): reserved seats.
alter table ticket_types add column seated boolean not null default false;

-- One row per seat. A seat is taken while order_id is set (held by a pending
-- order, or sold once ticket_id is set too); releasing clears both. A seat
-- whose pending order is past expires_at reads as available (D35).
create table seats (
  id              uuid primary key default gen_random_uuid(),
  ticket_type_id  uuid not null references ticket_types (id) on delete cascade,
  label           text not null check (label ~ '^[A-Za-z0-9-]{1,10}$'),
  position        integer not null,
  order_id        uuid references orders (id),
  ticket_id       uuid references tickets (id),
  constraint seats_position_key unique (ticket_type_id, position),
  constraint seats_sold_has_order check (ticket_id is null or order_id is not null)
);
create unique index seats_label_key on seats (ticket_type_id, lower(label));
create index seats_order_idx on seats (order_id) where order_id is not null;
create index seats_ticket_idx on seats (ticket_id) where ticket_id is not null;

-- R223, R226: the labels of a seated order line, and each ticket's seat.
alter table order_items add column seats text[];
alter table tickets add column seat text;
