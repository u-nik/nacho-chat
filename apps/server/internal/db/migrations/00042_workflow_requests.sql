-- +goose Up

-- The step web_request of workflows (specification 3.25). secret is the key a workflow signs the calls of its web
-- request steps with, sealed with the application's keys: one for all its steps, created with the first such step and
-- replaced by "New secret"; null until then.
alter table workflows add column secret bytea;

-- What the history keeps of a call: the status of the answer, if there was one, and how long the call took; never a
-- body.
alter table workflow_run_steps add column status integer;
alter table workflow_run_steps add column duration_ms integer;

-- The calls of web request steps a Space made in its current minute: at most 60 (specification 3.25), counted like
-- the fetches of link previews.
create table workflow_request_budgets (
    space_id     uuid        primary key references spaces (id) on delete cascade,
    window_start timestamptz not null,
    used         integer     not null
);

alter table workflow_request_budgets enable row level security;

create policy workflow_request_budgets_select on workflow_request_budgets for select
    using (space_id = nacho_space());
create policy workflow_request_budgets_insert on workflow_request_budgets for insert
    with check (space_id = nacho_space());
create policy workflow_request_budgets_update on workflow_request_budgets for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant select, insert, update on workflow_request_budgets to nacho_app;

-- +goose Down

drop table workflow_request_budgets;
alter table workflow_run_steps drop column duration_ms;
alter table workflow_run_steps drop column status;
alter table workflows drop column secret;
