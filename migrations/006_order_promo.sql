-- F21 (SPEC §2.6): the order shows the promo code it used (upper case), or null.
alter table orders add column promo_code text;
