-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00065: the migration never holds two of the tables spaces, messages and
-- message_search at once. Whoever sends a message takes messages and then message_search, and the jobs of the search index
-- take them the other way round. Every statement can therefore run again: a pod that dies halfway leaves no version
-- behind, and the next one starts from the top.

-- +goose Up

-- The search index in partitions by Space (specification 5.11). The index of the words on message_search spans all
-- Spaces, and so does what PostgreSQL knows about how often a word occurs: a word that is rare in one Space and frequent
-- in others took most of a second with ten million messages. The partition of a Space holds little besides it. A hash of
-- the Space needs no partition for a new one. An entry also carries what a search is narrowed by, so that finding the
-- hits takes no look at the messages.
--
-- Expand: message_search stays what the application writes, and triggers bring every change over, whichever release it
-- comes from. What was there before, search_sweep copies Space by Space (migrations stay short), and until a Space is
-- complete, it is searched in message_search. The next release drops message_search.
create table if not exists search_entries (
    space_id        uuid        not null,
    message_id      uuid        not null,
    -- These four never change once a message is stored.
    conversation_id uuid        not null,
    author_id       uuid        not null,
    created_at      timestamptz not null,
    is_reply        boolean     not null,
    has_file        boolean     not null,
    -- Null as long as nobody has looked, as in message_search.
    has_link        boolean,
    search          tsvector    not null,
    primary key (space_id, message_id)
) partition by hash (space_id);

create index if not exists search_entries_search_idx on search_entries using gin (search);

-- +goose StatementBegin
do $$
begin
    for i in 0..63 loop
        execute format('create table if not exists search_entries_%s partition of search_entries for values with (modulus 64, remainder %s)', i, i);
    end loop;
end $$;
-- +goose StatementEnd

-- One after the other, because each locks the table it names.
-- +goose StatementBegin
do $$
begin
    if not exists (select from pg_constraint where conrelid = 'search_entries'::regclass and conname = 'search_entries_space_id_fkey') then
        alter table search_entries add constraint search_entries_space_id_fkey
            foreign key (space_id) references spaces (id) on delete cascade;
    end if;
end $$;
-- +goose StatementEnd

-- +goose StatementBegin
do $$
begin
    if not exists (select from pg_constraint where conrelid = 'search_entries'::regclass and conname = 'search_entries_message_id_fkey') then
        alter table search_entries add constraint search_entries_message_id_fkey
            foreign key (space_id, message_id) references messages (space_id, id) on delete cascade;
    end if;
end $$;
-- +goose StatementEnd

-- The partitions themselves are open to nobody but their owner: the policies apply to what is asked of the whole table.
-- +goose StatementBegin
alter table search_entries enable row level security;
drop policy if exists search_entries_select on search_entries;
create policy search_entries_select on search_entries for select
    using (space_id = nacho_space());
drop policy if exists search_entries_insert on search_entries;
create policy search_entries_insert on search_entries for insert
    with check (space_id = nacho_space());
drop policy if exists search_entries_update on search_entries;
create policy search_entries_update on search_entries for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
drop policy if exists search_entries_delete on search_entries;
create policy search_entries_delete on search_entries for delete
    using (space_id = nacho_space());
grant select, insert, update, delete on search_entries to nacho_app;
-- +goose StatementEnd

-- The Spaces whose entries from before this migration are not all in the partitions yet, and up to which message they
-- are. The job deletes the row with the last ones; a Space that is created from now on never has one.
create table if not exists search_unfilled (
    space_id    uuid primary key references spaces (id) on delete cascade,
    filled_upto uuid not null default '00000000-0000-0000-0000-000000000000'
);

-- +goose StatementBegin
alter table search_unfilled enable row level security;
drop policy if exists search_unfilled_select on search_unfilled;
create policy search_unfilled_select on search_unfilled for select
    using (space_id = nacho_space());
drop policy if exists search_unfilled_update on search_unfilled;
create policy search_unfilled_update on search_unfilled for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
drop policy if exists search_unfilled_delete on search_unfilled;
create policy search_unfilled_delete on search_unfilled for delete
    using (space_id = nacho_space());
grant select, update, delete on search_unfilled to nacho_app;
-- +goose StatementEnd

-- Copies entries of message_search into the partitions, or anew if they are there. For the triggers and the job; whoever
-- calls it holds the messages, whose files change only with their entry. The policies apply to it.
-- +goose StatementBegin
create or replace function nacho_copy_search(space uuid, messages uuid[]) returns void
    language sql
    set search_path = public, pg_temp
    as $$
    insert into search_entries (space_id, message_id, conversation_id, author_id, created_at, is_reply, has_file, has_link, search)
    select x.space_id, x.message_id, m.conversation_id, m.author_id, m.created_at, m.thread_root_id is not null,
           exists (select from files f where f.space_id = m.space_id and f.message_id = m.id and f.deleted_at is null),
           x.has_link, x.search
    from message_search x
    join messages m on m.space_id = x.space_id and m.id = x.message_id
    where x.space_id = space
      and x.message_id = any (messages)
    order by x.message_id
    on conflict (space_id, message_id) do update
        set has_file = excluded.has_file, has_link = excluded.has_link, search = excluded.search
    $$;
revoke all on function nacho_copy_search(uuid, uuid[]) from public;
grant execute on function nacho_copy_search(uuid, uuid[]) to nacho_app;
-- +goose StatementEnd

-- Once for each statement, with all the entries it wrote: an import and the jobs write hundreds at a time.
-- +goose StatementBegin
create or replace function nacho_mirror_search() returns trigger
    language plpgsql
    set search_path = public, pg_temp
    set plan_cache_mode = force_custom_plan
    as $$
declare
    space uuid;
begin
    if tg_op = 'DELETE' then
        -- By the Space as a value: PostgreSQL then plans for its partition, and locks no other.
        for space in select distinct g.space_id from gone g loop
            delete from search_entries e using gone g where e.space_id = space and g.space_id = space and e.message_id = g.message_id;
        end loop;
    else
        perform nacho_copy_search(w.space_id, array_agg(w.message_id)) from written w group by w.space_id;
    end if;
    return null;
end
$$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace trigger message_search_mirror_insert after insert on message_search
    referencing new table as written for each statement execute function nacho_mirror_search();
create or replace trigger message_search_mirror_update after update on message_search
    referencing new table as written for each statement execute function nacho_mirror_search();
create or replace trigger message_search_mirror_delete after delete on message_search
    referencing old table as gone for each statement execute function nacho_mirror_search();
-- +goose StatementEnd

-- Only now: the triggers waited for everybody who was writing entries, so whatever they did not see is there to copy. A
-- Space created since is complete, and copying it once more changes nothing.
insert into search_unfilled (space_id) select id from spaces on conflict (space_id) do nothing;

-- The next Spaces in search_unfilled after one; worker then fills them one by one.
-- +goose StatementBegin
create or replace function nacho_spaces_to_fill(after uuid, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select u.space_id from search_unfilled u where u.space_id > after order by u.space_id limit max_rows $$;
revoke all on function nacho_spaces_to_fill(uuid, integer) from public;
grant execute on function nacho_spaces_to_fill(uuid, integer) to nacho_app;
-- +goose StatementEnd

-- The latest messages of the Space of the transaction before before_id that match the words, in conversations of the
-- member and as the filters want them: null and false leave one out. At most max_rows, the newest first, as IDs. Like
-- nacho_search_candidates (00067), which it replaces for this release, it runs as the owner, because row-level security
-- keeps PostgreSQL from the index of the words; it says nothing about what the member may read that
-- SearchAmongCandidates does not check again.
--
-- PostgreSQL expects a word, or a filter, in a Space as often as in the others of its partition, and reads all of the
-- Space from the newest message backwards where it expects enough hits on the way and there are none. So the function
-- decides by what it sees. It looks through the latest 10,000 messages first, where a common word has its latest hits,
-- and through 90,000 more if they bring the rest at the rate of the first ones. Otherwise it takes the index of the words,
-- and all the hits it names, without a limit that would lead PostgreSQL back to the messages.
--
-- A Space that is not complete yet has its candidates from message_search, for the whole Space and without the filters.
-- +goose StatementBegin
create or replace function nacho_find_messages(words tsquery, member uuid, conversation uuid, author uuid, since timestamptz,
                                    until timestamptz, with_file boolean, with_link boolean, replies boolean,
                                    before_id uuid, max_rows integer) returns setof uuid
    language plpgsql stable security definer
    set search_path = public, pg_temp
    set plan_cache_mode = force_custom_plan
    as $$
declare
    -- As a value: PostgreSQL then plans for the partition of the Space, and locks no other.
    space    uuid := nacho_space();
    readable uuid[];
    reach    integer := 10000;
    looked   integer;
    oldest   uuid := before_id;
    found    uuid[] := '{}';
    more     uuid[];
begin
    if exists (select from search_unfilled u where u.space_id = space) then
        return query select nacho_search_candidates(words, before_id, max_rows);
        return;
    end if;
    readable := array(
        select c.conversation_id
        from conversation_members c
        join conversations v on v.space_id = c.space_id and v.id = c.conversation_id and v.deleted_at is null
        where c.space_id = space
          and c.member_id = member
          and (conversation is null or c.conversation_id = conversation));
    loop
        select coalesce(array_agg(l.message_id order by l.message_id desc) filter (
                   where l.search @@ words
                     and l.conversation_id = any (readable)
                     and (author is null or l.author_id = author)
                     and (since is null or l.created_at >= since)
                     and (until is null or l.created_at < until)
                     and (not with_file or l.has_file)
                     and (not with_link or l.has_link)
                     and (not replies or l.is_reply)), '{}'),
               count(*),
               (array_agg(l.message_id order by l.message_id))[1]
        into more, looked, oldest
        from (
            select e.*
            from search_entries e
            where e.space_id = space
              and e.message_id < oldest
            order by e.message_id desc
            limit reach
        ) l;
        found := found || more;
        if looked < reach or cardinality(found) >= max_rows then
            return query select f.message_id from unnest(found) with ordinality as f (message_id, place) order by f.place limit max_rows;
            return;
        end if;
        exit when reach > 10000 or cardinality(found) * 10 < max_rows;
        reach := 90000;
    end loop;
    return query select f.message_id from unnest(found) with ordinality as f (message_id, place) order by f.place;
    return query
        with older as materialized (
            select e.message_id
            from search_entries e
            where e.space_id = space
              and e.search @@ words
              and e.message_id < oldest
              and e.conversation_id = any (readable)
              and (author is null or e.author_id = author)
              and (since is null or e.created_at >= since)
              and (until is null or e.created_at < until)
              and (not with_file or e.has_file)
              and (not with_link or e.has_link)
              and (not replies or e.is_reply)
        )
        select o.message_id
        from older o
        order by o.message_id desc
        limit max_rows - cardinality(found);
end
$$;
revoke all on function nacho_find_messages(tsquery, uuid, uuid, uuid, timestamptz, timestamptz, boolean, boolean, boolean, uuid, integer) from public;
grant execute on function nacho_find_messages(tsquery, uuid, uuid, uuid, timestamptz, timestamptz, boolean, boolean, boolean, uuid, integer) to nacho_app;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
drop trigger if exists message_search_mirror_delete on message_search;
drop trigger if exists message_search_mirror_update on message_search;
drop trigger if exists message_search_mirror_insert on message_search;
-- +goose StatementEnd
drop function if exists nacho_find_messages(tsquery, uuid, uuid, uuid, timestamptz, timestamptz, boolean, boolean, boolean, uuid, integer);
drop function if exists nacho_spaces_to_fill(uuid, integer);
drop function if exists nacho_mirror_search();
drop function if exists nacho_copy_search(uuid, uuid[]);
drop table if exists search_unfilled;
alter table if exists search_entries drop constraint if exists search_entries_message_id_fkey;
drop table if exists search_entries;
