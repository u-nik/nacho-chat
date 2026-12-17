-- +goose Up

-- Buttons on a message (specification 3.7): a part of the message that can be clicked. In this release only a workflow
-- creates them (3.25). buttons are the buttons as the API carries them, each with its ID, label and style, in the
-- order the message shows them. choosers are the members who may choose; null means everybody in the conversation.
-- state is open until somebody chooses (decided), the time runs out (expired) or what waited for the choice stops
-- waiting (closed); button_id, chosen_by and chosen_at say who chose what and when. expires_at is the time to
-- expire, job_id the job that expires the buttons then; any other does nothing. The row goes with its message.
create table message_actions (
    space_id   uuid        not null references spaces (id) on delete cascade,
    message_id uuid        not null,
    buttons    jsonb       not null,
    choosers   uuid[],
    state      text        not null default 'open' check (state in ('open', 'decided', 'expired', 'closed')),
    button_id  uuid,
    chosen_by  uuid,
    chosen_at  timestamptz,
    expires_at timestamptz not null,
    job_id     bigint,
    created_at timestamptz not null default now(),
    primary key (space_id, message_id),
    check ((state = 'decided') = (button_id is not null and chosen_by is not null and chosen_at is not null)),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, chosen_by) references memberships (space_id, id)
);

-- What a person chose, for the access request.
create index message_actions_chosen_by_idx on message_actions (space_id, chosen_by, chosen_at) where chosen_by is not null;

alter table message_actions enable row level security;

create policy message_actions_select on message_actions for select
    using (space_id = nacho_space());
create policy message_actions_insert on message_actions for insert
    with check (space_id = nacho_space());
create policy message_actions_update on message_actions for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy message_actions_delete on message_actions for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on message_actions to nacho_app;

-- The message whose buttons a waiting run waits for (3.25): set while the run is waiting, null otherwise. No foreign
-- key: a deleted message keeps its row, and the purge of a channel tells the run through the job of the buttons.
alter table workflow_runs add column waiting_message_id uuid;

-- The run that waits for the buttons of a message.
create index workflow_runs_waiting_idx on workflow_runs (space_id, waiting_message_id) where waiting_message_id is not null;

-- +goose Down
drop index workflow_runs_waiting_idx;
alter table workflow_runs drop column waiting_message_id;
drop table message_actions;
