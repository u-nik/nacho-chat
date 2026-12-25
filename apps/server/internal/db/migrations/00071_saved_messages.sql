-- +goose Up

-- A message a member has saved for themselves (specification 3.31), at most one row per member and message. Only the
-- member sees it: nobody else learns that a row is there. remind_at is when they want to be reminded of it, empty
-- without a reminder; it stays after that time, and the entry counts as due until the member sets a new time, takes the
-- reminder away or removes the entry. job_id is the job of the queue that reminds them, empty once it has: a job whose
-- number is not the one in the row has been replaced and does nothing. version counts the changes for If-Match.
--
-- The row goes with the access to its message, in the same transaction: when the message is deleted, when the member
-- leaves the conversation or the Space, and with the channel. conversation_id says which rows those are.
--
-- The references are in the order in which transactions lock those tables: creating them locks each against writing.
create table saved_messages (
    space_id        uuid        not null references spaces (id) on delete cascade,
    member_id       uuid        not null,
    message_id      uuid        not null,
    conversation_id uuid        not null,
    saved_at        timestamptz not null default now(),
    remind_at       timestamptz,
    job_id          bigint,
    version         integer     not null default 1,
    primary key (space_id, member_id, message_id),
    check (job_id is null or remind_at is not null),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- What goes with a message, and what goes with a channel. The list of a member is short and comes from the primary key.
create index saved_messages_message_idx on saved_messages (space_id, message_id);
create index saved_messages_conversation_idx on saved_messages (space_id, conversation_id);

alter table saved_messages enable row level security;

create policy saved_messages_select on saved_messages for select
    using (space_id = nacho_space());
create policy saved_messages_insert on saved_messages for insert
    with check (space_id = nacho_space());
create policy saved_messages_update on saved_messages for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy saved_messages_delete on saved_messages for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on saved_messages to nacho_app;

-- +goose Down
drop table saved_messages;
