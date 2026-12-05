-- F23 (delta-2: R236, R237): how many times a ticket has been passed on (at most 3).
alter table tickets add column transfer_count integer not null default 0
  constraint tickets_transfer_count check (transfer_count between 0 and 3);
