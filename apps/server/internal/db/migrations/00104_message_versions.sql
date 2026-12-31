-- +goose Up

-- What a message of a person said before it was edited (specification 3.7), for its author alone: one row per text it had
-- before the one in messages.body. number counts from 1, which is the first text that was kept, in the order the texts
-- applied; applied_at is since when it did, and via the application the message named meanwhile (3.30). Beyond the limit
-- the oldest one after the first goes, so numbers can be missing. What was edited before this table existed has no row.
--
-- account_id is the account of the author. The message outlives it (3.1), and what it said before does not: the deletion
-- of the account takes it out of each Space, and the reference takes what a worker of the previous release leaves.
--
-- The references are in the order in which transactions lock those tables: creating them locks each against writing.
create table message_versions (
    space_id   uuid        not null,
    message_id uuid        not null,
    account_id uuid        not null,
    number     integer     not null,
    body       text        not null,
    via        text,
    applied_at timestamptz not null,
    primary key (space_id, message_id, number),
    foreign key (account_id) references accounts (id) on delete cascade,
    foreign key (space_id) references spaces (id) on delete cascade,
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);
create index message_versions_account_idx on message_versions (account_id);

alter table message_versions enable row level security;

create policy message_versions_select on message_versions for select
    using (space_id = nacho_space());
create policy message_versions_insert on message_versions for insert
    with check (space_id = nacho_space());
create policy message_versions_delete on message_versions for delete
    using (space_id = nacho_space());

grant select, insert, delete on message_versions to nacho_app;

-- A message that is deleted keeps its row as a placeholder, whoever deletes it: a person, retention (3.35) or the other
-- Space of a shared channel. What it said before goes in the same statement, also where a pod of the previous release
-- deletes it, which does not know the table: during a rollout, or after going back to that release.
-- +goose StatementBegin
create function nacho_forget_message_versions() returns trigger
    language plpgsql
    set search_path = public, pg_temp
    as $$
begin
    delete from message_versions v where v.space_id = new.space_id and v.message_id = new.id;
    return null;
end $$;
-- +goose StatementEnd

create trigger messages_forget_versions
    after update of deleted_at on messages
    for each row
    when (old.deleted_at is null and new.deleted_at is not null)
    execute function nacho_forget_message_versions();

-- As in 00074, and as long as an earlier text of a message shows the emoji: its author can bring that text back.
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
                                    from message_versions v
                                    where v.space_id = m.space_id
                                      and v.message_id = m.id
                                      and strpos(v.body, '<:' || e.id::text || '>') > 0)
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

drop trigger messages_forget_versions on messages;
drop function nacho_forget_message_versions();
drop table message_versions;
