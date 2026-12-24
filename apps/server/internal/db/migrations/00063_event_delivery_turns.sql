-- +goose Up

-- The calls of event subscriptions a Space made in its current minute (specification 3.26, 5.7), counted like the
-- calls of web request steps (workflow_request_budgets): what goes beyond the budget waits for the next minute.
create table event_delivery_budgets (
    space_id     uuid        primary key references spaces (id) on delete cascade,
    window_start timestamptz not null,
    used         integer     not null
);

alter table event_delivery_budgets enable row level security;

create policy event_delivery_budgets_select on event_delivery_budgets for select
    using (space_id = nacho_space());
create policy event_delivery_budgets_insert on event_delivery_budgets for insert
    with check (space_id = nacho_space());
create policy event_delivery_budgets_update on event_delivery_budgets for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant select, insert, update on event_delivery_budgets to nacho_app;

-- An address that keeps timing out loses its place: timeouts counts the calls of a subscription that timed out in a
-- row, and from a few on held_until says until when none of its calls is made. After that one call tries the address
-- again, which moves held_until on for as long as it is under way. Any other outcome of a call ends both. A constant
-- default and a nullable column: neither rewrites the table, and the release before leaves both alone.
alter table event_subscriptions add column timeouts integer not null default 0;
alter table event_subscriptions add column held_until timestamptz;

-- +goose Down

alter table event_subscriptions drop column held_until;
alter table event_subscriptions drop column timeouts;
drop table event_delivery_budgets;
