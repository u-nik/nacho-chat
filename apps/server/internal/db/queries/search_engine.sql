-- name: SearchIndexKept :one
-- Whether changes of messages are written to the index of a search engine (specification 5.11). Asked after the change,
-- in its transaction: whoever begins an index waits for the transactions that did not see it yet.
select (index_name is not null)::boolean as kept
from search_engine;

-- name: GetSearchEngine :one
select *
from search_engine;

-- name: BeginSearchIndex :exec
-- From now on the changes go to this index, and what was there before is written by a job.
update search_engine
set index_name    = @index_name::text,
    layout        = @layout,
    complete      = false,
    after_space   = '00000000-0000-0000-0000-000000000000',
    after_message = '00000000-0000-0000-0000-000000000000',
    looks         = 0,
    looked_at     = now(),
    progressed_at = now();

-- name: LoseSearchIndex :exec
-- There is no complete index any more, and a new one is to be made. The installation is behind from then on, however often
-- making one fails.
update search_engine
set complete      = false,
    progressed_at = now()
where complete;

-- name: LeaveSearchIndex :execrows
-- Nobody writes an index any more: the installation has given up its search engine.
update search_engine
set index_name = null,
    complete   = false
where index_name is not null;

-- name: NoteSearchIndexProgress :exec
update search_engine
set after_space   = @after_space,
    after_message = @after_message,
    progressed_at = now()
where index_name = @index_name::text;

-- name: CompleteSearchIndex :exec
update search_engine
set complete      = true,
    progressed_at = now()
where index_name = @index_name::text;

-- name: LookAtSearchIndex :exec
-- looks is one more than the index says. It is noted here first, then there.
update search_engine
set looks     = @looks,
    looked_at = now()
where index_name = @index_name::text;

-- name: TransactionsThatAsked :one
-- The transactions under way that have changed something and asked whether an index is kept (SearchIndexKept), of those
-- given or, without any, of all: whoever reads a table has a lock on it until their transaction ends, and whoever changes
-- something one on their own number. One that asks from now on sees the index there is. Transactions that have nothing to
-- do with it are not among them, such as those of other databases on the server or a backup, which only reads.
select coalesce(array_agg(asked.virtualtransaction), '{}')::text[] as transactions
from (
    select l.virtualtransaction
    from pg_catalog.pg_locks l
    where l.granted
      and l.pid <> pg_backend_pid()
      and (sqlc.narg('among')::text[] is null or l.virtualtransaction = any (sqlc.narg('among')::text[]))
    group by l.virtualtransaction
    having bool_or(l.locktype = 'transactionid' and l.mode = 'ExclusiveLock')
       and bool_or(l.locktype = 'relation' and l.relation = 'search_engine'::regclass
                   and l.database = (select d.oid from pg_catalog.pg_database d where d.datname = current_database()))
) asked;

-- name: SpacesAfter :many
select nacho_spaces_after(@after, @max_rows);

-- name: ListSearchDocuments :many
-- What the index of a search engine holds of the given messages, as far as they are in the search at all: their text,
-- that of a message they forward and the names of their files, once as they are written and once as the words
-- PostgreSQL finds in them, in both languages of the search. The files of a message that forwards another one are that
-- one's. The texts are those of IndexMessages, so both searches find the same words.
select m.id, m.revision, m.conversation_id, m.author_id, m.created_at,
       (m.thread_root_id is not null)::boolean as in_thread,
       coalesce(x.has_link, false) as has_link,
       n.names <> '' as has_file,
       t.own::text as own,
       t.forwarded::text as forwarded,
       to_tsvector(nacho_search_config('de'), t.own) as own_de,
       to_tsvector(nacho_search_config('en'), t.own) as own_en,
       to_tsvector(nacho_search_config('de'), t.forwarded) as forwarded_de,
       to_tsvector(nacho_search_config('en'), t.forwarded) as forwarded_en
from messages m
join message_search x on x.space_id = m.space_id and x.message_id = m.id
left join message_forwards w on w.space_id = m.space_id and w.message_id = m.id
cross join lateral (
    select coalesce(string_agg(f.name, ' ' order by f.position), '') as names
    from files f
    where f.space_id = m.space_id
      and f.message_id = m.id
      and f.deleted_at is null
) n
cross join lateral (
    select ' ' || n.names || ' ' || regexp_replace(n.names, '[._\-()\[\]{}+,;=~]+', ' ', 'g') as names
) files
cross join lateral (
    select regexp_replace(m.body, '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g') ||
               case when w.message_id is null then files.names else '' end as own,
           coalesce(regexp_replace(w.body, '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g') || files.names, '') as forwarded
) t
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and m.deleted_at is null;

-- name: ListSearchWords :many
-- The words PostgreSQL searches for when it is given these, one after the other: what a language leaves of each, with
-- its place in it. One of which nothing is left, such as a stop word, returns no row.
select w.number::integer as number, l.lexeme::text as word, p.place::integer as place
from unnest(@words::text[]) with ordinality w (word, number)
cross join lateral unnest(to_tsvector(nacho_search_config(@search_language), w.word)) l
cross join lateral unnest(l.positions) p (place)
order by 1, 3, 2;

-- name: ListSearchedConversations :many
-- The conversations a member finds messages of: those they belong to, and with conversation_id only that one.
select cm.conversation_id
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and (sqlc.narg('conversation_id')::uuid is null or cm.conversation_id = sqlc.narg('conversation_id'));

-- name: CheckSearchHits :many
-- Which of the messages a search engine found the member finds now: the index hears of a deletion, or of a file that is
-- gone, a moment later. forward_gone is a message whose copy of another one still has the text of an original that is
-- gone (specification 3.32), as in SearchMessages: it is a hit only for its own text, and none for the filters on files
-- and links.
select m.id,
       exists (
           select 1 from message_forwards g
           where g.space_id = m.space_id and g.message_id = m.id and g.cleared_at is null and g.original_id is not null
             and not exists (
                 select 1 from messages o
                 join conversations p on p.space_id = o.space_id and p.id = o.conversation_id and p.deleted_at is null
                 left join message_forwards b on b.space_id = o.space_id and b.message_id = o.id
                 where o.space_id = g.space_id and o.id = g.original_id and o.deleted_at is null
                   and (g.author_id is not null or b.cleared_at is null))) as forward_gone
from messages m
join message_search x on x.space_id = m.space_id and x.message_id = m.id
join conversations c on c.space_id = m.space_id and c.id = m.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = m.space_id and cm.conversation_id = m.conversation_id and cm.member_id = @member_id
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and m.deleted_at is null
  and (not @has_file::boolean or exists (
      select 1 from files f
      where f.space_id = m.space_id and f.message_id = m.id and f.deleted_at is null))
  and (not @has_link::boolean or x.has_link);

-- name: AttendSearchEngine :exec
-- Somebody was there to look after the index, although the engine did not answer.
update search_engine
set looked_at = now();
