-- +goose Up

-- The emoji of a Space (specification 3.28): a name that is unique among the emoji the Space has not removed, and a
-- picture the server wrote itself, as a PNG, kept in the database like the icon of a Space (5.10). image_id changes
-- with every new picture and is the version in its address. Removing an emoji frees its name, but the row stays,
-- marked removed_at, until no message and no reaction refers to it any more: emoji_cleanup deletes it then (5.9).
create table custom_emoji (
    space_id   uuid        not null references spaces (id) on delete cascade,
    id         uuid        not null,
    name       text        not null,
    image_id   uuid        not null,
    media_type text        not null,
    data       bytea       not null,
    created_by uuid        not null,
    created_at timestamptz not null default now(),
    removed_at timestamptz,
    primary key (space_id, id),
    foreign key (space_id, created_by) references memberships (space_id, id)
);

-- A name belongs to one emoji at a time; a removed one gives it back.
create unique index custom_emoji_name_idx on custom_emoji (space_id, name) where removed_at is null;
-- What emoji_cleanup looks at: only removed emoji, a few at a time.
create index custom_emoji_removed_idx on custom_emoji (removed_at) where removed_at is not null;

-- Which messages used an emoji while it was there: in their text, when they were sent or edited, or in a reaction. A row
-- is only ever added; emoji_cleanup checks what each still says before it deletes a removed emoji, and the rows go with
-- the emoji or the message.
create table custom_emoji_uses (
    space_id   uuid not null references spaces (id) on delete cascade,
    emoji_id   uuid not null,
    message_id uuid not null,
    primary key (space_id, emoji_id, message_id),
    foreign key (space_id, emoji_id) references custom_emoji (space_id, id) on delete cascade,
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);

-- The history asks per page of messages which removed emoji they used, and purging a channel deletes its messages.
create index custom_emoji_uses_message_idx on custom_emoji_uses (space_id, message_id);

alter table custom_emoji enable row level security;
alter table custom_emoji_uses enable row level security;

create policy custom_emoji_select on custom_emoji for select
    using (space_id = nacho_space());
create policy custom_emoji_insert on custom_emoji for insert
    with check (space_id = nacho_space());
create policy custom_emoji_update on custom_emoji for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy custom_emoji_uses_select on custom_emoji_uses for select
    using (space_id = nacho_space());
create policy custom_emoji_uses_insert on custom_emoji_uses for insert
    with check (space_id = nacho_space());

grant select, insert, update on custom_emoji to nacho_app;
grant select, insert on custom_emoji_uses to nacho_app;

-- Who may add emoji: owners and admins, and with this setting every member (3.15). On by default.
alter table spaces add column members_may_add_emoji boolean not null default true;

-- Deletes the emoji that were removed before removed_before and to which nothing refers any more: no message that is
-- not deleted and still carries the token in its text or in a reaction. It runs across Spaces and therefore with the
-- privileges of its owner, like nacho_remove_closed_invitations. Nothing new comes to refer to an emoji once it is
-- removed (only one that is there is recorded in custom_emoji_uses), and removed_before lies a day back: a
-- transaction that read the emoji before its removal has ended. What someone holds is skipped.
-- +goose StatementBegin
create function nacho_remove_unused_emoji(removed_before timestamptz, max_rows integer) returns integer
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

revoke all on function nacho_remove_unused_emoji(timestamptz, integer) from public;
grant execute on function nacho_remove_unused_emoji(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_remove_unused_emoji(timestamptz, integer);
alter table spaces drop column members_may_add_emoji;
drop table custom_emoji_uses;
drop table custom_emoji;
