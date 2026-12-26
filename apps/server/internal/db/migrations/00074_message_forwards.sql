-- +goose Up

-- What a message that forwards another one carries of it (specification 3.32): a copy of the original as it was at that
-- moment, next to the comment, which is the text of the message itself. said_at is when the original was written. Its
-- files are files of the message that forwards it (files.message_id), each with the file it was copied from
-- (files.original_id).
--
-- original_id and original_conversation_id say where the original stands, without a foreign key: it may be gone for
-- good while the copy stays. The API names them only to who can read the original. A copy that came with a shared
-- channel from another Space has neither: its author is only a name there (author_name; empty once their account is
-- deleted, which author_account_id is for). Whoever forwards such a copy on refers to the message of this Space that
-- brought it.
--
-- label_name, label_emoji and via are those of the original (messages): they say what else stood next to its author.
-- withheld are the files that were not cleared when the message was forwarded, by name. cleared_at is when the original
-- was deleted: the text, the label, the application and the names are gone then, and the files are deleted.
create table message_forwards (
    space_id                 uuid        not null references spaces (id) on delete cascade,
    message_id               uuid        not null,
    original_id              uuid,
    original_conversation_id uuid,
    author_id                uuid,
    author_name              text,
    author_account_id        uuid,
    kind                     text        not null check (kind in ('text', 'action')),
    body                     text        not null,
    said_at                  timestamptz not null,
    label_name               text,
    label_emoji              text,
    via                      text,
    withheld                 jsonb       not null default '[]',
    cleared_at               timestamptz,
    primary key (space_id, message_id),
    check ((original_id is null) = (original_conversation_id is null)),
    check ((author_id is null) = (author_name is not null)),
    check (author_id is null or original_id is not null),
    check (author_account_id is null or author_name is not null),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, author_id) references memberships (space_id, id)
);

-- The copies of a message, and those of a channel, which go when the original does.
create index message_forwards_original_idx on message_forwards (space_id, original_id, message_id)
    where original_id is not null and cleared_at is null;
create index message_forwards_origin_idx on message_forwards (space_id, original_conversation_id, message_id)
    where original_conversation_id is not null and cleared_at is null;

-- The copies that name somebody of another Space, for the deletion of their account.
create index message_forwards_account_idx on message_forwards (author_account_id) where author_account_id is not null;

alter table message_forwards enable row level security;

create policy message_forwards_select on message_forwards for select
    using (space_id = nacho_space());
create policy message_forwards_insert on message_forwards for insert
    with check (space_id = nacho_space());
create policy message_forwards_update on message_forwards for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy message_forwards_delete on message_forwards for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on message_forwards to nacho_app;

-- Across all Spaces: the messages whose copy of another one should be gone and is not, because the original was
-- deleted, or its channel, or the message itself, by a pod that knows no copies yet or without the job that clears
-- them. A copy of what came from another Space (without author_id) should also be gone once the message that brought it
-- has lost it.
-- +goose StatementBegin
create function nacho_forwards_left_behind(max_rows integer)
    returns table (space_id uuid, message_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select f.space_id, f.message_id
        from message_forwards f
        join messages own on own.space_id = f.space_id and own.id = f.message_id
        where own.deleted_at is not null
           or (f.cleared_at is null
               and f.original_id is not null
               and not exists (select 1
                               from messages m
                               join conversations c on c.space_id = m.space_id and c.id = m.conversation_id
                               left join message_forwards b on b.space_id = m.space_id and b.message_id = m.id
                               where m.space_id = f.space_id
                                 and m.id = f.original_id
                                 and m.deleted_at is null
                                 and c.deleted_at is null
                                 and (f.author_id is not null or b.cleared_at is null)))
        order by f.space_id, f.message_id
        limit max_rows
    $$;
-- +goose StatementEnd

revoke all on function nacho_forwards_left_behind(integer) from public;
grant execute on function nacho_forwards_left_behind(integer) to nacho_app;

-- Across all Spaces: the messages that forward a file whose content has been on its way since before created_before. Not
-- those of a copy a shared channel brought (without original_id): the sync of the channel copies its files (00033).
-- +goose StatementBegin
create function nacho_forwarded_files_waiting(created_before timestamptz, max_rows integer)
    returns table (space_id uuid, message_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select distinct f.space_id, f.message_id
        from files f
        join message_forwards w on w.space_id = f.space_id and w.message_id = f.message_id and w.original_id is not null
        where f.status = 'uploading'
          and f.arrived is null
          and f.created_at < created_before
          and f.original_id is not null
          and f.deleted_at is null
        order by f.space_id, f.message_id
        limit max_rows
    $$;
-- +goose StatementEnd

revoke all on function nacho_forwarded_files_waiting(timestamptz, integer) from public;
grant execute on function nacho_forwarded_files_waiting(timestamptz, integer) to nacho_app;

-- As in 00033, and where a copy that came with a shared channel names the account.
-- +goose StatementBegin
create or replace function nacho_spaces_with_stand_ins_of(account uuid)
    returns table (space_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select named.space_id
        from (select e.space_id from external_members e where e.peer_account_id = account
              union
              select f.space_id from message_forwards f where f.author_account_id = account) named
        where exists (select 1 from accounts a where a.id = account and a.deleted_at is not null)
    $$;
-- +goose StatementEnd

-- As in 00047, and as long as the copy of another message a message carries shows the emoji.
-- +goose StatementBegin
create or replace function nacho_remove_unused_emoji(removed_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with unused as (
            select e.space_id, e.id
            from custom_emoji e
            where e.removed_at < removed_before
              and not exists (
                  select 1
                  from custom_emoji_uses u
                  join messages m on m.space_id = u.space_id and m.id = u.message_id
                  where u.space_id = e.space_id
                    and u.emoji_id = e.id
                    and m.deleted_at is null
                    and (strpos(m.body, '<:' || e.id::text || '>') > 0
                         or exists (select 1
                                    from message_forwards f
                                    where f.space_id = m.space_id
                                      and f.message_id = m.id
                                      and strpos(f.body, '<:' || e.id::text || '>') > 0)
                         or exists (select 1
                                    from reactions r
                                    where r.space_id = m.space_id
                                      and r.message_id = m.id
                                      and r.emoji_key = '<:' || e.id::text || '>')))
            limit max_rows
            for update of e skip locked),
        removed as (
            delete from custom_emoji e
            using unused
            where e.space_id = unused.space_id and e.id = unused.id
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

-- +goose Down

-- +goose StatementBegin
create or replace function nacho_remove_unused_emoji(removed_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with unused as (
            select e.space_id, e.id
            from custom_emoji e
            where e.removed_at < removed_before
              and not exists (
                  select 1
                  from custom_emoji_uses u
                  join messages m on m.space_id = u.space_id and m.id = u.message_id
                  where u.space_id = e.space_id
                    and u.emoji_id = e.id
                    and m.deleted_at is null
                    and (strpos(m.body, '<:' || e.id::text || '>') > 0
                         or exists (select 1
                                    from reactions r
                                    where r.space_id = m.space_id
                                      and r.message_id = m.id
                                      and r.emoji_key = '<:' || e.id::text || '>')))
            limit max_rows
            for update of e skip locked),
        removed as (
            delete from custom_emoji e
            using unused
            where e.space_id = unused.space_id and e.id = unused.id
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_spaces_with_stand_ins_of(account uuid)
    returns table (space_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select distinct e.space_id
        from external_members e
        where e.peer_account_id = account
          and exists (select 1 from accounts a where a.id = account and a.deleted_at is not null)
    $$;
-- +goose StatementEnd

drop function nacho_forwarded_files_waiting(timestamptz, integer);
drop function nacho_forwards_left_behind(integer);
drop table message_forwards;
