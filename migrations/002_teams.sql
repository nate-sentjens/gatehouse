-- delta-1 (Addendum A): nested teams inside an org, team membership, and an
-- optional team on each event. Additive only. Composite foreign keys keep a
-- team's parent, a team member and an event's team inside the same org (D30).

create table teams (
  id              uuid primary key default gen_random_uuid(),
  seq             bigint generated always as identity unique,
  org_id          uuid not null references orgs (id) on delete cascade,
  parent_team_id  uuid,
  name            text not null check (char_length(name) between 1 and 200),
  created_at      timestamptz not null default now(),
  constraint teams_org_id_id_key unique (org_id, id),
  -- R162: a team with children can't be deleted (checked in the handler first).
  constraint teams_parent_fk foreign key (org_id, parent_team_id) references teams (org_id, id),
  -- R164: the handler also rejects descendants; this catches the trivial cycle.
  constraint teams_not_own_parent check (parent_team_id is null or parent_team_id <> id)
);
create index teams_org_idx on teams (org_id, seq);
create index teams_parent_idx on teams (parent_team_id) where parent_team_id is not null;

-- R167, R169, R171: one role per (team, user); only org members; leaving the
-- org or deleting the team removes the membership.
create table team_members (
  team_id     uuid not null,
  org_id      uuid not null,
  user_id     uuid not null,
  role        text not null check (role in ('lead', 'member')),
  seq         bigint generated always as identity unique,
  created_at  timestamptz not null default now(),
  primary key (team_id, user_id),
  constraint team_members_team_fk foreign key (org_id, team_id)
    references teams (org_id, id) on delete cascade,
  constraint team_members_membership_fk foreign key (org_id, user_id)
    references memberships (org_id, user_id) on delete cascade
);
create index team_members_user_idx on team_members (org_id, user_id);
create index team_members_list_idx on team_members (team_id, seq);

-- R179, R180: an event belongs to no team (null) or to a team of its org.
alter table events add column team_id uuid;
alter table events add constraint events_team_fk foreign key (org_id, team_id) references teams (org_id, id);
create index events_team_idx on events (team_id) where team_id is not null;
