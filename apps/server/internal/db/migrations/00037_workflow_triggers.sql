-- +goose Up

-- Workflows that start by themselves (specification 3.25): a message with a keyword, a reaction, a person joining.
-- trigger_key names what started a run, unique per workflow, so that the job that starts runs starts nothing twice
-- when it comes again: the message, the person, message and emoji of a reaction, or the person, channel and moment
-- of joining. A run started by hand has none.
alter table workflow_runs add column trigger_key uuid;

create unique index workflow_runs_trigger_key_idx on workflow_runs (space_id, workflow_id, trigger_key)
    where trigger_key is not null;

-- How many runs the caps kept a workflow from starting, by the hour in which it happened. The history shows the sum
-- of the last 24 hours; the job that counts removes what is older for the workflow, and the rows go with it.
create table workflow_capped_starts (
    space_id    uuid        not null references spaces (id) on delete cascade,
    workflow_id uuid        not null,
    hour        timestamptz not null,
    count       integer     not null check (count > 0),
    primary key (space_id, workflow_id, hour),
    foreign key (space_id, workflow_id) references workflows (space_id, id) on delete cascade
);

alter table workflow_capped_starts enable row level security;

create policy workflow_capped_starts_select on workflow_capped_starts for select
    using (space_id = nacho_space());
create policy workflow_capped_starts_insert on workflow_capped_starts for insert
    with check (space_id = nacho_space());
create policy workflow_capped_starts_update on workflow_capped_starts for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy workflow_capped_starts_delete on workflow_capped_starts for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on workflow_capped_starts to nacho_app;

-- +goose Down
drop table workflow_capped_starts;
drop index workflow_runs_trigger_key_idx;
alter table workflow_runs drop column trigger_key;
