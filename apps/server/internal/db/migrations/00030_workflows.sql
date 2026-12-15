-- +goose Up

-- Workflows (specification 3.25): a trigger and steps that a Space sets up without code and switches on in the
-- channels where they should run. member_id is the bot the workflow acts as, fixed when it is created. trigger and
-- steps are stored as the API carries them, the steps as a tree. state is draft until somebody publishes it,
-- published while it may run, disabled once the system switched it off; state_reason says why (failing).
-- failed_runs counts the runs that failed in a row. mention_channel says whether a step may address everybody at
-- once (@channel, @here). version counts the saved changes for If-Match. A removed workflow keeps its row, so that
-- the runs still stored name it, until the cleanup takes both.
create table workflows (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    name            text        not null,
    description     text        not null default '',
    emoji           text        not null default '',
    time_zone       text        not null default 'UTC',
    member_id       uuid        not null,
    trigger         jsonb       not null,
    steps           jsonb       not null default '[]',
    state           text        not null default 'draft' check (state in ('draft', 'published', 'disabled')),
    state_reason    text,
    mention_channel boolean     not null default false,
    failed_runs     integer     not null default 0,
    version         integer     not null default 1,
    created_by      uuid        not null,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    removed_at      timestamptz,
    primary key (space_id, id),
    check ((state = 'disabled') = (state_reason is not null)),
    foreign key (space_id, member_id) references bots (space_id, member_id) on delete cascade,
    foreign key (space_id, created_by) references memberships (space_id, id)
);

-- What the cleanup removes, across all Spaces.
create index workflows_removed_idx on workflows (removed_at) where removed_at is not null;

-- A workflow switched on in one channel. The row has an ID of its own: a later trigger gives it an address. It
-- goes with its workflow, when that is removed, and with its channel.
create table workflow_channels (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    workflow_id     uuid        not null,
    conversation_id uuid        not null,
    activated_by    uuid        not null,
    activated_at    timestamptz not null default now(),
    primary key (space_id, id),
    unique (space_id, workflow_id, conversation_id),
    foreign key (space_id, workflow_id) references workflows (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, activated_by) references memberships (space_id, id)
);

-- What is switched on in a channel, and how many workflows it has.
create index workflow_channels_conversation_idx on workflow_channels (space_id, conversation_id);

-- One execution of a workflow in one channel. trigger and steps are copied when it starts: editing the workflow
-- does not change a run that is under way. position is the step that is due, null once the run has ended.
-- variables hold what the trigger and the steps provide; they and the copy of the steps are deleted when the run
-- ends: the history holds no content. job_id is the job of the queue that is due to go on with the run; any other does nothing. client_id
-- names a run started by hand for the client that started it. The states are no check here: later parts add some.
create table workflow_runs (
    space_id         uuid        not null references spaces (id) on delete cascade,
    id               uuid        not null,
    workflow_id      uuid        not null,
    workflow_version integer     not null,
    conversation_id  uuid        not null,
    trigger          jsonb       not null,
    steps            jsonb       not null,
    started_by       uuid,
    client_id        uuid,
    state            text        not null default 'queued',
    position         uuid,
    variables        jsonb,
    failure          text,
    failed_step      uuid,
    job_id           bigint,
    started_at       timestamptz not null default now(),
    ended_at         timestamptz,
    primary key (space_id, id),
    unique (space_id, workflow_id, conversation_id, started_by, client_id),
    foreign key (space_id, workflow_id) references workflows (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, started_by) references memberships (space_id, id)
);

-- The history of a workflow, newest first.
create index workflow_runs_history_idx on workflow_runs (space_id, workflow_id, started_at desc, id desc);
-- The runs of a channel, which go with it.
create index workflow_runs_conversation_idx on workflow_runs (space_id, conversation_id);
-- The runs that are not finished, which the caps count.
create index workflow_runs_unfinished_idx on workflow_runs (space_id, workflow_id) where ended_at is null;
-- What the cleanup removes, across all Spaces.
create index workflow_runs_ended_idx on workflow_runs (ended_at) where ended_at is not null;
-- What a person started, for the access request.
create index workflow_runs_started_by_idx on workflow_runs (space_id, started_by, id) where started_by is not null;

-- Per executed step of a run its outcome and time, in the order of execution (ordinal).
create table workflow_run_steps (
    space_id uuid        not null references spaces (id) on delete cascade,
    run_id   uuid        not null,
    step_id  uuid        not null,
    ordinal  integer     not null,
    type     text        not null,
    outcome  text        not null,
    failure  text,
    at       timestamptz not null default now(),
    primary key (space_id, run_id, step_id),
    foreign key (space_id, run_id) references workflow_runs (space_id, id) on delete cascade
);

alter table workflows enable row level security;
alter table workflow_channels enable row level security;
alter table workflow_runs enable row level security;
alter table workflow_run_steps enable row level security;

create policy workflows_select on workflows for select
    using (space_id = nacho_space());
create policy workflows_insert on workflows for insert
    with check (space_id = nacho_space());
create policy workflows_update on workflows for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy workflow_channels_select on workflow_channels for select
    using (space_id = nacho_space());
create policy workflow_channels_insert on workflow_channels for insert
    with check (space_id = nacho_space());
create policy workflow_channels_delete on workflow_channels for delete
    using (space_id = nacho_space());

create policy workflow_runs_select on workflow_runs for select
    using (space_id = nacho_space());
create policy workflow_runs_insert on workflow_runs for insert
    with check (space_id = nacho_space());
create policy workflow_runs_update on workflow_runs for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy workflow_run_steps_select on workflow_run_steps for select
    using (space_id = nacho_space());
create policy workflow_run_steps_insert on workflow_run_steps for insert
    with check (space_id = nacho_space());

grant select, insert, update on workflows to nacho_app;
grant select, insert, delete on workflow_channels to nacho_app;
grant select, insert, update on workflow_runs to nacho_app;
grant select, insert on workflow_run_steps to nacho_app;

-- Removes the runs that ended before ended_before across all Spaces, with their steps, at most max_rows per call,
-- and returns how many there were. The function locks no Space; it skips rows that someone holds.
-- +goose StatementBegin
create function nacho_remove_old_workflow_runs(ended_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with old as (
            select space_id, id
            from workflow_runs
            where ended_at < ended_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from workflow_runs r
            using old
            where r.space_id = old.space_id and r.id = old.id
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

revoke all on function nacho_remove_old_workflow_runs(timestamptz, integer) from public;
grant execute on function nacho_remove_old_workflow_runs(timestamptz, integer) to nacho_app;

-- Removes the workflows that were removed before removed_before and have no run left, across all Spaces, at most
-- max_rows per call, and returns how many there were. Removing a workflow cancels its unfinished runs, so its last
-- run has gone by then.
-- +goose StatementBegin
create function nacho_remove_removed_workflows(removed_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with old as (
            select w.space_id, w.id
            from workflows w
            where w.removed_at < removed_before
              and not exists (select 1 from workflow_runs r where r.space_id = w.space_id and r.workflow_id = w.id)
            limit max_rows
            for update of w skip locked),
        removed as (
            delete from workflows w
            using old
            where w.space_id = old.space_id and w.id = old.id
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

revoke all on function nacho_remove_removed_workflows(timestamptz, integer) from public;
grant execute on function nacho_remove_removed_workflows(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_remove_removed_workflows(timestamptz, integer);
drop function nacho_remove_old_workflow_runs(timestamptz, integer);
drop table workflow_run_steps;
drop table workflow_runs;
drop table workflow_channels;
drop table workflows;
