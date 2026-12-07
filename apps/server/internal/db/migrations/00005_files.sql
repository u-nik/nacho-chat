-- +goose Up

-- How much the files of a Space may take up together, in bytes (default 5 GiB; later dependent on the plan).
alter table spaces add column file_quota bigint not null default 5368709120 check (file_quota >= 0);

-- An uploaded file. It is registered for a conversation and, once sent, is attached to a message there
-- (message_id, position). object_key is its place in object storage, under the prefix of the Space and a
-- random name; media_type is what the server detected at the start of the file, not what the browser
-- claims. The status follows the flow in 5.10 of the specification: uploading, being scanned, cleared or
-- blocked; unscanned marks a file that is cleared without the scanner having been able to read it. width
-- and height are set on an image that could be read, the thumbnail details once there is one. A deleted
-- file carries deleted_at: it no longer counts and can no longer be retrieved; a job removes its object and
-- its row 30 days later. That is why the row outlives its message and its conversation: the references to
-- them become empty when those go for good (position stays and then means nothing).
create table files (
    space_id         uuid        not null references spaces (id) on delete cascade,
    id               uuid        not null,
    conversation_id  uuid,
    uploader_id      uuid        not null,
    name             text        not null,
    size             bigint      not null check (size > 0),
    media_type       text        not null default 'application/octet-stream',
    object_key       text        not null unique,
    status           text        not null default 'uploading' check (status in ('uploading', 'scanning', 'released', 'blocked')),
    unscanned        boolean     not null default false,
    width            integer,
    height           integer,
    thumbnail_key    text,
    thumbnail_width  integer,
    thumbnail_height integer,
    message_id       uuid,
    position         integer,
    deleted_at       timestamptz,
    created_at       timestamptz not null default now(),
    primary key (space_id, id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete set null (conversation_id),
    foreign key (space_id, uploader_id) references memberships (space_id, id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete set null (message_id)
);

create index files_message_idx on files (space_id, message_id, position) where message_id is not null and deleted_at is null;
create index files_conversation_idx on files (space_id, conversation_id) where deleted_at is null;
-- For the cleanup jobs: what was never sent, and what is deleted.
create index files_unsent_idx on files (created_at) where message_id is null and deleted_at is null;
create index files_deleted_idx on files (deleted_at) where deleted_at is not null;

alter table files enable row level security;

create policy files_select on files for select
    using (space_id = nacho_space());
create policy files_insert on files for insert
    with check (space_id = nacho_space());
create policy files_update on files for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
-- Only what is marked as deleted can be removed for good.
create policy files_delete on files for delete
    using (space_id = nacho_space() and deleted_at is not null);

grant select, insert, update, delete on files to nacho_app;

-- Marks files as deleted that were registered or uploaded but never sent. The function runs across all
-- Spaces and locks none: it skips rows that someone holds (a message is being sent right now), and what it
-- marks still meets the condition after it has locked the row.
-- +goose StatementBegin
create function nacho_abandon_files(created_before timestamptz, max_rows integer) returns integer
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

-- Spaces with files that were deleted before deleted_before; worker then removes their objects and rows
-- per Space.
-- +goose StatementBegin
create function nacho_spaces_with_files_to_remove(deleted_before timestamptz, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from files where deleted_at < deleted_before limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_abandon_files(timestamptz, integer) from public;
revoke all on function nacho_spaces_with_files_to_remove(timestamptz, integer) from public;
grant execute on function nacho_abandon_files(timestamptz, integer) to nacho_app;
grant execute on function nacho_spaces_with_files_to_remove(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_with_files_to_remove(timestamptz, integer);
drop function nacho_abandon_files(timestamptz, integer);
drop table files;
alter table spaces drop column file_quota;
