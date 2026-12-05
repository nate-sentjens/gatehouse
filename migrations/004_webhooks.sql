-- F11 (R140–R153) with delta-1 lead webhooks (R185, R186, D28).
-- A webhook records who created it and its scope, fixed at creation:
-- 'org' (created by an owner) or 'lead' (created by a non-owner lead).
alter table webhooks
  add column created_by uuid references users (id) on delete set null,
  add column scope text not null default 'org' constraint webhooks_scope check (scope in ('org', 'lead')),
  add constraint webhooks_lead_has_creator check (scope = 'org' or created_by is not null);
create index webhooks_creator_idx on webhooks (org_id, created_by, seq);

-- D28: lead-scoped webhooks are filtered by the event the action belongs to.
alter table webhook_events add column event_id uuid references events (id) on delete cascade;
