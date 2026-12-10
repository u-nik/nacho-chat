-- +goose Up

-- A message a member has written for later (specification 3.18): the server sends it at send_at as if the member
-- sent it then, into the conversation or as a reply to thread_root_id. client_id is the identifier the sent
-- message carries, so that a repeated run of the job sends nothing twice. Only the author sees the row. state is
-- pending until the time; if sending fails, the row stays as failed with the reason in failure, and nothing is
-- retried on its own. job_id is the job of the queue that sends it: a job whose number is not the one in the row
-- has been replaced by a new time and does nothing. version counts the changes for If-Match. The row goes when the
-- message is sent, when the author deletes it, leaves the Space or is removed from it, and with its channel.
create table scheduled_messages (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    conversation_id uuid        not null,
    thread_root_id  uuid,
    author_id       uuid        not null,
    client_id       uuid        not null,
    body            text        not null,
    send_at         timestamptz not null,
    state           text        not null default 'pending' check (state in ('pending', 'failed')),
    failure         text        check (failure in ('not_member', 'no_access', 'archived', 'mention_not_allowed',
                                                   'thread_gone', 'invalid', 'error')),
    job_id          bigint,
    version         integer     not null default 1,
    created_at      timestamptz not null default now(),
    primary key (space_id, id),
    unique (space_id, conversation_id, author_id, client_id),
    check ((state = 'failed') = (failure is not null)),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, thread_root_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, author_id) references memberships (space_id, id)
);

-- The member's list, by time, and how many they have.
create index scheduled_messages_author_idx on scheduled_messages (space_id, author_id, send_at, id);

alter table scheduled_messages enable row level security;

create policy scheduled_messages_select on scheduled_messages for select
    using (space_id = nacho_space());
create policy scheduled_messages_insert on scheduled_messages for insert
    with check (space_id = nacho_space());
create policy scheduled_messages_update on scheduled_messages for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy scheduled_messages_delete on scheduled_messages for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on scheduled_messages to nacho_app;

-- The files of a scheduled message belong to it until it is sent: then they are attached to the message, and the
-- reference becomes empty when the row goes. Deleting the scheduled message deletes them first.
alter table files
    add column scheduled_message_id uuid,
    add foreign key (space_id, scheduled_message_id)
        references scheduled_messages (space_id, id) on delete set null (scheduled_message_id);

create index files_scheduled_idx on files (space_id, scheduled_message_id) where scheduled_message_id is not null;

-- What is never sent is withdrawn after 24 hours, except what waits with a scheduled message (specification 3.11).
-- Pods of the previous release call the function as well; for them it changes nothing, as they never set the column.
-- +goose StatementBegin
create or replace function nacho_abandon_files(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with unsent as (
            select space_id, id
            from files
            where message_id is null and scheduled_message_id is null and deleted_at is null
              and created_at < created_before
            limit max_rows
            for update skip locked),
        marked as (
            update files f
            set deleted_at = now()
            from unsent
            where f.space_id = unsent.space_id and f.id = unsent.id
              and f.message_id is null and f.scheduled_message_id is null and f.deleted_at is null
            returning 1)
        select count(*)::integer from marked
    $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
create or replace function nacho_abandon_files(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with unsent as (
            select space_id, id
            from files
            where message_id is null and deleted_at is null and created_at < created_before
            limit max_rows
            for update skip locked),
        marked as (
            update files f
            set deleted_at = now()
            from unsent
            where f.space_id = unsent.space_id and f.id = unsent.id
            returning 1)
        select count(*)::integer from marked
    $$;
-- +goose StatementEnd
drop index files_scheduled_idx;
alter table files drop column scheduled_message_id;
drop table scheduled_messages;
