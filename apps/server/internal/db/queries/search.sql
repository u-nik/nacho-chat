-- name: IndexMessages :exec
-- Rewrites the search index of the given messages: the text without the identifiers of mentions, channels
-- and emoji of the Space (internal/chat/mentions.go), plus the names of the files, once as written and once split at
-- their separators. Without the second, "report" would not find the file "report_final.pdf": the full-text
-- search reads a file name as one word.
-- The language applies as the Space has it at the time of writing, not as at the start of the transaction: a
-- language change committed in between already applies (specification 3.12).
-- The messages are locked before their row in the index is written, in the order of their ID: the same order
-- as for editing and deleting (first the message, then the index). Whoever is editing or deleting right now is
-- waited for, then PostgreSQL reads the newest state; a message deleted in the meantime drops out. A job that
-- afterwards marks what is in the index (MarkMessagesIndexed) thus already holds the rows the way it changes
-- them.
insert into message_search (space_id, message_id, search)
select m.space_id, m.id,
       to_tsvector(nacho_search_config(s.search_language),
                   regexp_replace(m.body, '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g') || ' ' || n.names || ' ' ||
                   regexp_replace(n.names, '[._\-()\[\]{}+,;=~]+', ' ', 'g'))
from messages m
join spaces s on s.id = m.space_id
cross join lateral (
    select coalesce(string_agg(f.name, ' ' order by f.position), '') as names
    from files f
    where f.space_id = m.space_id
      and f.message_id = m.id
      and f.deleted_at is null
) n
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and m.deleted_at is null
order by m.id
for no key update of m
on conflict (space_id, message_id) do update set search = excluded.search;

-- name: RemoveFromSearch :exec
delete from message_search
where space_id = @space_id
  and message_id = @message_id;

-- name: SearchMessages :many
-- Messages whose text or file names match the query, the newest first; only from conversations the member
-- belongs to. before_id is the last message of the previous page. marked is the text with the words that
-- matched between the two characters from mark_start and mark_end; it is only produced for the rows of the
-- page.
select sqlc.embed(m),
       ts_headline(nacho_search_config(@search_language),
                   regexp_replace(m.body, '<[@#]&?[0-9a-z-]+>', ' ', 'g'),
                   websearch_to_tsquery(nacho_search_config(@search_language), @query),
                   'HighlightAll=true, StartSel=' || @mark_start::text || ', StopSel=' || @mark_end::text)::text as marked
from (
    select x.message_id
    from message_search x
    join messages h on h.space_id = x.space_id and h.id = x.message_id
    join conversations c on c.space_id = h.space_id and c.id = h.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = h.space_id and cm.conversation_id = h.conversation_id and cm.member_id = @member_id
    where x.space_id = @space_id
      and x.search @@ websearch_to_tsquery(nacho_search_config(@search_language), @query)
      and x.message_id < @before_id
      and h.deleted_at is null
      and (sqlc.narg('conversation_id')::uuid is null or h.conversation_id = sqlc.narg('conversation_id'))
      and (sqlc.narg('author_id')::uuid is null or h.author_id = sqlc.narg('author_id'))
      and (sqlc.narg('since')::timestamptz is null or h.created_at >= sqlc.narg('since'))
      and (sqlc.narg('until')::timestamptz is null or h.created_at < sqlc.narg('until'))
      and (not @has_file::boolean or exists (
          select 1 from files f
          where f.space_id = h.space_id and f.message_id = h.id and f.deleted_at is null))
    order by x.message_id desc
    limit @max_rows
) hit
join messages m on m.space_id = @space_id and m.id = hit.message_id
order by m.id desc;

-- name: ListMessagesToIndex :many
-- The next messages of a Space for the search index, in the order of their ID: all, or only those that are
-- not in it yet.
select id
from messages
where space_id = @space_id
  and id > @after
  and deleted_at is null
  and (not @only_missing::boolean or not search_indexed)
order by id
limit @max_rows;

-- name: MarkMessagesIndexed :exec
update messages
set search_indexed = true
where space_id = @space_id
  and id = any (@ids::uuid[])
  and not search_indexed;

-- name: SpacesToIndex :many
select nacho_spaces_to_index(@max_rows);
