-- +goose Up

-- The import of a Slack workspace (specification 3.34, 5.16). An owner uploads the export of the workspace, a job reads
-- what is in it, the owner chooses channels, and further jobs write them. The channels stay hidden until all of them
-- are finished. No column is added to an existing table that would rewrite its rows.

-- A member of the kind 'imported' stands for somebody of the workspace who is no member of the Space: the author of what
-- they wrote there. It has no account, acts in nothing and carries the status 'removed', which keeps it out of the list
-- of members, every count and every suggestion. The checks of 00024 require the role Member of it, as of every kind but
-- 'person'. Every row there is satisfies the wider check: `not valid` spares the scan under the lock (like 00033).
alter table memberships drop constraint memberships_kind_check;
alter table memberships add constraint memberships_kind_check check (kind in ('person', 'bot', 'external', 'imported')) not valid;

-- An import that is cancelled takes its stand-ins with it, once nothing of theirs is left. No other member is ever
-- deleted without its Space: the application still has no right to, only to call this.
-- +goose StatementBegin
create function nacho_remove_stand_ins(ids uuid[]) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with removed as (
            delete from memberships m
            where m.space_id = nacho_space()
              and m.id = any (ids)
              and m.kind = 'imported'
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd
revoke all on function nacho_remove_stand_ins(uuid[]) from public;
grant execute on function nacho_remove_stand_ins(uuid[]) to nacho_app;

-- A channel an import is writing carries deleted_at until it is finished: everything that reads channels passes over
-- it, also the pods of the release before, and one of a cancelled import is removed as any deleted channel. importing
-- tells the two apart. imported_at stays with the channel; reactions from before it are no news to anybody (3.9).
alter table conversations add column importing boolean not null default false;
alter table conversations add column imported_at timestamptz;
alter table conversations add constraint conversations_importing_check check (not importing or deleted_at is not null) not valid;

-- An import, from the upload of the archive to the report. at_channel, at_day and at_message say where the next job
-- goes on: the channel in the order of import_channels, the file of the channel and the message in the file. open_turns
-- counts the turns of its jobs that have begun and not ended: more than one means that a process died with them.
-- object_key is where the archive lies, empty once it is gone.
create table space_imports (
    space_id              uuid        not null references spaces (id) on delete cascade,
    id                    uuid        not null,
    status                text        not null default 'uploading'
        check (status in ('uploading', 'checking', 'ready', 'importing', 'cancelling', 'done', 'cancelled', 'failed')),
    created_by            uuid        not null,
    language              text        not null,
    file_name             text        not null,
    file_size             bigint      not null check (file_size > 0),
    object_key            text,
    failure               text        check (failure in ('no_export', 'too_large', 'infected', 'expired', 'error')),
    listed                boolean     not null default false,
    at_channel            integer     not null default 0,
    at_day                integer     not null default 0,
    at_message            integer     not null default 0,
    open_turns            integer     not null default 0,
    unreadable            integer     not null default 0,
    private_conversations integer     not null default 0,
    members               integer     not null default 0,
    stand_ins             integer     not null default 0,
    created_at            timestamptz not null default now(),
    updated_at            timestamptz not null default now(),
    finished_at           timestamptz,
    primary key (space_id, id),
    foreign key (space_id, created_by) references memberships (space_id, id)
);

-- One import at a time in a Space.
create unique index space_imports_open_idx on space_imports (space_id)
    where status in ('uploading', 'checking', 'ready', 'importing', 'cancelling');
-- What the job that cleans up looks for across Spaces: archives that are still there, and imports that have not ended.
create index space_imports_archive_idx on space_imports (created_at) where object_key is not null;
create index space_imports_running_idx on space_imports (updated_at) where status in ('uploading', 'checking', 'importing', 'cancelling');

-- The public channels of the workspace. name is what the channel will be called here. messages and the columns after it
-- count what the export has, imported the messages that are written. pins waits for the messages it names.
create table import_channels (
    space_id        uuid        not null references spaces (id) on delete cascade,
    import_id       uuid        not null,
    position        integer     not null,
    source_id       text        not null,
    source_name     text        not null,
    name            text        not null default '',
    topic           text        not null default '',
    description     text        not null default '',
    archived        boolean     not null default false,
    created_at      timestamptz,
    pins            jsonb       not null default '[]',
    messages        integer     not null default 0,
    first_at        timestamptz,
    last_at         timestamptz,
    files           integer     not null default 0,
    left_out        integer     not null default 0,
    unreadable      integer     not null default 0,
    workspace_emoji integer     not null default 0,
    chosen          boolean     not null default false,
    conversation_id uuid,
    imported        integer     not null default 0,
    primary key (space_id, import_id, position),
    foreign key (space_id, import_id) references space_imports (space_id, id) on delete cascade
);

-- The people and bots of the workspace, as long as the import runs: member_id is who they are here, as soon as
-- something that names them has been written, and wrote says that something they wrote is there. aliases are the other
-- names messages have for a bot.
create table import_people (
    space_id  uuid    not null references spaces (id) on delete cascade,
    import_id uuid    not null,
    source_id text    not null,
    name      text    not null,
    email     text    not null default '',
    bot       boolean not null default false,
    aliases   text[]  not null default '{}',
    messages  integer not null default 0,
    member_id uuid,
    wrote     boolean not null default false,
    primary key (space_id, import_id, source_id),
    foreign key (space_id, import_id) references space_imports (space_id, id) on delete cascade
);

create index import_people_messages_idx on import_people (space_id, import_id, messages desc, source_id) where messages > 0;

-- Whom a member of the kind 'imported' stands for. The address, in lower case, finds the stand-in when somebody who has
-- confirmed it joins the Space: the stand-in becomes their membership and the row goes. Only owners see it.
create table imported_members (
    space_id  uuid not null references spaces (id) on delete cascade,
    member_id uuid not null,
    import_id uuid not null,
    source_id text not null,
    email     text,
    primary key (space_id, member_id),
    foreign key (space_id, member_id) references memberships (space_id, id) on delete cascade
);

create unique index imported_members_email_idx on imported_members (space_id, email) where email is not null;
create index imported_members_source_idx on imported_members (space_id, source_id);
create index imported_members_import_idx on imported_members (space_id, import_id, member_id);

alter table space_imports enable row level security;
alter table import_channels enable row level security;
alter table import_people enable row level security;
alter table imported_members enable row level security;

create policy space_imports_select on space_imports for select using (space_id = nacho_space());
create policy space_imports_insert on space_imports for insert with check (space_id = nacho_space());
create policy space_imports_update on space_imports for update using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy import_channels_select on import_channels for select using (space_id = nacho_space());
create policy import_channels_insert on import_channels for insert with check (space_id = nacho_space());
create policy import_channels_update on import_channels for update using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy import_channels_delete on import_channels for delete using (space_id = nacho_space());

create policy import_people_select on import_people for select using (space_id = nacho_space());
create policy import_people_insert on import_people for insert with check (space_id = nacho_space());
create policy import_people_update on import_people for update using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy import_people_delete on import_people for delete using (space_id = nacho_space());

create policy imported_members_select on imported_members for select using (space_id = nacho_space());
create policy imported_members_insert on imported_members for insert with check (space_id = nacho_space());
create policy imported_members_update on imported_members for update using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy imported_members_delete on imported_members for delete using (space_id = nacho_space());

grant select, insert, update on space_imports to nacho_app;
grant select, insert, update, delete on import_channels to nacho_app;
grant select, insert, update, delete on import_people to nacho_app;
grant select, insert, update, delete on imported_members to nacho_app;

-- The Spaces with an import that is due for the job that cleans up: an archive older than archives_before, or an import
-- in which nothing has happened since stuck_before (uploads: since uploads_before). A question across Spaces, answered
-- with their IDs alone.
-- +goose StatementBegin
create function nacho_spaces_with_stale_imports(archives_before timestamptz, uploads_before timestamptz, stuck_before timestamptz, max_rows integer)
    returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select distinct due.space_id
        from (
            select i.space_id from space_imports i where i.object_key is not null and i.created_at < archives_before
            union all
            select i.space_id from space_imports i where i.object_key is not null and i.status in ('done', 'cancelled', 'failed') and i.finished_at < uploads_before
            union all
            select i.space_id from space_imports i where i.status = 'uploading' and i.updated_at < uploads_before
            union all
            select i.space_id from space_imports i where i.status in ('checking', 'importing', 'cancelling') and i.updated_at < stuck_before
        ) due
        limit max_rows
    $$;
-- +goose StatementEnd
revoke all on function nacho_spaces_with_stale_imports(timestamptz, timestamptz, timestamptz, integer) from public;
grant execute on function nacho_spaces_with_stale_imports(timestamptz, timestamptz, timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_with_stale_imports(timestamptz, timestamptz, timestamptz, integer);
drop table imported_members;
drop table import_people;
drop table import_channels;
drop table space_imports;
-- A channel that was still being written goes with its messages: nobody has seen it, and nothing would remove it later.
delete from conversations where importing;
alter table conversations drop constraint conversations_importing_check;
alter table conversations drop column imported_at;
alter table conversations drop column importing;
drop function nacho_remove_stand_ins(uuid[]);
-- What stand-ins wrote keeps an author: they stay as removed members without an account.
update memberships set kind = 'person', status = 'removed' where kind = 'imported';
alter table memberships drop constraint memberships_kind_check;
alter table memberships add constraint memberships_kind_check check (kind in ('person', 'bot', 'external'));
