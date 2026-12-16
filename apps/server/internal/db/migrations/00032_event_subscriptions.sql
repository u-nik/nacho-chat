-- +goose Up

-- Event subscriptions (specification 3.26): a bot of a Space is told through a signed call to an address what happens
-- in the conversations it belongs to. event_types are the kinds it chose. secret is the signing secret, sealed with the
-- keys of the application (internal/secret), like that of a custom command. failing_since is when the first call of the
-- current run of failures failed, cleared by the next call that is delivered; disabled_at is set once calls failed for
-- 24 hours, and only enabling it again clears it; paused_until is set for a minute when too many calls wait. version is
-- the ETag of the subscription, raised by every change of what calling it takes: address, types, secret, state.
-- generation counts how often it was disabled: a call carries the generation it was queued in, and one from before it
-- was disabled is not made once it is enabled again. gap_since is since when its address may have missed calls that no
-- resync it received named yet: a pause, the calls not made when it was disabled, the failures of an address it had
-- before; the resync after enabling it reaches back that far, and one that arrives and covers it clears it.
create table event_subscriptions (
    space_id      uuid        not null references spaces (id) on delete cascade,
    id            uuid        not null,
    member_id     uuid        not null,
    url           text        not null,
    event_types   text[]      not null,
    secret        bytea       not null,
    created_by    uuid        not null,
    created_at    timestamptz not null default now(),
    version       integer     not null default 1,
    failing_since timestamptz,
    disabled_at   timestamptz,
    paused_until  timestamptz,
    generation    integer     not null default 0,
    gap_since     timestamptz,
    primary key (space_id, id),
    foreign key (space_id, member_id) references bots (space_id, member_id) on delete cascade,
    foreign key (space_id, created_by) references memberships (space_id, id)
);

create index event_subscriptions_member_idx on event_subscriptions (space_id, member_id);

-- One call of a subscription, from the moment it is queued: what it is about (event_type) and how it went. state is
-- pending while the call waits or is being retried, delivered after a 2xx, failed when it gave up, and dropped when it
-- was not made at all (the bot may no longer read what it is about, the subscription was disabled). status, error and
-- duration_ms describe the last attempt; nothing of the body is kept. The pending rows are the queue of the
-- subscription that its limit counts.
create table event_deliveries (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    subscription_id uuid        not null,
    event_type      text        not null,
    state           text        not null default 'pending' check (state in ('pending', 'delivered', 'failed', 'dropped')),
    attempts        integer     not null default 0,
    status          integer,
    error           text,
    duration_ms     integer,
    created_at      timestamptz not null default now(),
    attempted_at    timestamptz,
    finished_at     timestamptz,
    primary key (space_id, id),
    foreign key (space_id, subscription_id) references event_subscriptions (space_id, id) on delete cascade
);

create index event_deliveries_subscription_idx on event_deliveries (space_id, subscription_id, created_at desc);
create index event_deliveries_pending_idx on event_deliveries (space_id, subscription_id) where state = 'pending';

alter table event_subscriptions enable row level security;
alter table event_deliveries enable row level security;

create policy event_subscriptions_select on event_subscriptions for select
    using (space_id = nacho_space());
create policy event_subscriptions_insert on event_subscriptions for insert
    with check (space_id = nacho_space());
create policy event_subscriptions_update on event_subscriptions for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy event_subscriptions_delete on event_subscriptions for delete
    using (space_id = nacho_space());

create policy event_deliveries_select on event_deliveries for select
    using (space_id = nacho_space());
create policy event_deliveries_insert on event_deliveries for insert
    with check (space_id = nacho_space());
create policy event_deliveries_update on event_deliveries for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy event_deliveries_delete on event_deliveries for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on event_subscriptions to nacho_app;
grant select, insert, update, delete on event_deliveries to nacho_app;

-- +goose Down
drop table event_deliveries;
drop table event_subscriptions;
