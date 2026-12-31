-- name: IndexMessages :exec
-- Rewrites the search index of the given messages: the text, and that of a message it forwards, without the
-- identifiers of mentions, channels and emoji of the Space (internal/chat/mentions.go), plus the names of the files,
-- once as written and once split at their separators. Without the second, "report" would not find the file
-- "report_final.pdf": the full-text search reads a file name as one word.
-- The language applies as the Space has it at the time of writing, not as at the start of the transaction: a
-- language change committed in between already applies (specification 3.12).
-- with_link are the ones among them whose text, or the text they forward, has a link a preview could be fetched for
-- (internal/linkpreview).
-- The caller holds the messages, since a statement before this one: first the message, then its row in the index, as
-- for editing and deleting. A lock taken in here would not do. After waiting for it, PostgreSQL reads the message
-- again, but of the forwarded text and the files it keeps what it saw before the wait, and would write back what was
-- deleted meanwhile.
-- A self-deleting message gets no entry: with an empty one, a search that only excludes words would find it.
insert into message_search (space_id, message_id, search, has_link)
select m.space_id, m.id,
       to_tsvector(nacho_search_config(s.search_language),
                   regexp_replace(m.body || coalesce(' ' || w.body, ''), '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g') ||
                   ' ' || n.names || ' ' ||
                   regexp_replace(n.names, '[._\-()\[\]{}+,;=~]+', ' ', 'g')),
       m.id = any (@with_link::uuid[])
from messages m
join spaces s on s.id = m.space_id
left join message_forwards w on w.space_id = m.space_id and w.message_id = m.id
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
  and not exists (select 1
                  from self_deleting_messages d
                  where d.space_id = m.space_id
                    and d.message_id = m.id)
order by m.id
on conflict (space_id, message_id) do update set search = excluded.search, has_link = excluded.has_link;

-- name: RemoveFromSearch :exec
delete from message_search
where space_id = @space_id
  and message_id = @message_id;

-- name: ReadSearch :one
-- How PostgreSQL reads each of the texts as a search in the given language, in their order. It accepts any text and
-- never reports a syntax error; a text without a word to search for is empty. The queries below take what
-- internal/chat/search_words.go makes of the answers, as words.
select array(
    select websearch_to_tsquery(nacho_search_config(@search_language), t.body)::text
    from unnest(@texts::text[]) with ordinality as t (body, place)
    order by t.place
)::text[] as readings;

-- name: SearchCandidates :many
-- The next messages of the Space of the transaction that match the query, in the conversations of the member and as the
-- filters want them, the newest first (nacho_find_messages). In a Space whose search index is not complete yet they come
-- from every conversation and without the filters. Either way, only SearchAmongCandidates says which of them the member
-- finds.
select c.message_id::uuid
from nacho_find_messages(cast(@words::text as tsquery), @member_id, sqlc.narg('conversation_id')::uuid, sqlc.narg('author_id')::uuid,
                         sqlc.narg('since')::timestamptz, sqlc.narg('until')::timestamptz, @has_file::boolean, @has_link::boolean,
                         @in_threads::boolean, @before_id, @max_rows) as c (message_id)
order by c.message_id desc;

-- name: SearchAmongCandidates :many
-- SearchMessages, looking only at the given candidates instead of everything before a message. All other conditions
-- are the same and stay in step with it.
select x.message_id
from message_search x
join messages h on h.space_id = x.space_id and h.id = x.message_id
join conversations c on c.space_id = h.space_id and c.id = h.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = h.space_id and cm.conversation_id = h.conversation_id and cm.member_id = @member_id
where x.space_id = @space_id
  and x.search @@ cast(@words::text as tsquery)
  and x.message_id = any (@candidates::uuid[])
  and h.deleted_at is null
  and (sqlc.narg('conversation_id')::uuid is null or h.conversation_id = sqlc.narg('conversation_id'))
  and (sqlc.narg('author_id')::uuid is null or h.author_id = sqlc.narg('author_id'))
  and (sqlc.narg('since')::timestamptz is null or h.created_at >= sqlc.narg('since'))
  and (sqlc.narg('until')::timestamptz is null or h.created_at < sqlc.narg('until'))
  and (not @has_file::boolean or exists (
      select 1 from files f
      where f.space_id = h.space_id and f.message_id = h.id and f.deleted_at is null))
  -- Null, not known yet, is no link.
  and (not @has_link::boolean or x.has_link)
  and (not @in_threads::boolean or h.thread_root_id is not null)
  and not exists (
      select 1 from message_forwards g
      where g.space_id = h.space_id and g.message_id = h.id and g.cleared_at is null and g.original_id is not null
        and not exists (
            select 1 from messages o
            join conversations p on p.space_id = o.space_id and p.id = o.conversation_id and p.deleted_at is null
            left join message_forwards b on b.space_id = o.space_id and b.message_id = o.id
            where o.space_id = g.space_id and o.id = g.original_id and o.deleted_at is null
              and (g.author_id is not null or b.cleared_at is null))
        and (@has_file or @has_link or not
             to_tsvector(nacho_search_config(@search_language),
                         regexp_replace(h.body, '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g'))
                 @@ cast(@words::text as tsquery)))
order by x.message_id desc
limit @max_rows;

-- name: SearchMessages :many
-- The messages whose text or file names match the query, the newest first; only from conversations the member
-- belongs to. before_id is the last message of the previous page. Under row-level security it cannot use the index of
-- the words (specification 5.11): for a word that hardly occurs it reads the whole Space. It is for what the candidates
-- of the index leave open.
-- The index still has the text and the files of a copy whose original is gone (ForwardGone), and has_link may stand
-- for a link in that text, until a job clears the copy (specification 3.32). Until then such a message is a hit only
-- for its own text, and none for the filters on files and links.
select x.message_id
from message_search x
join messages h on h.space_id = x.space_id and h.id = x.message_id
join conversations c on c.space_id = h.space_id and c.id = h.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = h.space_id and cm.conversation_id = h.conversation_id and cm.member_id = @member_id
where x.space_id = @space_id
  and x.search @@ cast(@words::text as tsquery)
  and x.message_id < @before_id
  and h.deleted_at is null
  and (sqlc.narg('conversation_id')::uuid is null or h.conversation_id = sqlc.narg('conversation_id'))
  and (sqlc.narg('author_id')::uuid is null or h.author_id = sqlc.narg('author_id'))
  and (sqlc.narg('since')::timestamptz is null or h.created_at >= sqlc.narg('since'))
  and (sqlc.narg('until')::timestamptz is null or h.created_at < sqlc.narg('until'))
  and (not @has_file::boolean or exists (
      select 1 from files f
      where f.space_id = h.space_id and f.message_id = h.id and f.deleted_at is null))
  -- Null, not known yet, is no link.
  and (not @has_link::boolean or x.has_link)
  and (not @in_threads::boolean or h.thread_root_id is not null)
  and not exists (
      select 1 from message_forwards g
      where g.space_id = h.space_id and g.message_id = h.id and g.cleared_at is null and g.original_id is not null
        and not exists (
            select 1 from messages o
            join conversations p on p.space_id = o.space_id and p.id = o.conversation_id and p.deleted_at is null
            left join message_forwards b on b.space_id = o.space_id and b.message_id = o.id
            where o.space_id = g.space_id and o.id = g.original_id and o.deleted_at is null
              and (g.author_id is not null or b.cleared_at is null))
        and (@has_file or @has_link or not
             to_tsvector(nacho_search_config(@search_language),
                         regexp_replace(h.body, '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g'))
                 @@ cast(@words::text as tsquery)))
order by x.message_id desc
limit @max_rows;

-- name: RankMessages :many
-- The given messages, of which the member finds each, by how well they match the query, the best first. A match loses
-- half of its worth with every half_life_seconds of its age; with the logarithm that is a sum in which the present does
-- not occur, so the same messages have the same relevance, and stand in the same order, whenever somebody asks. Of two
-- that match equally well, the newer one comes first. least_rank stands in for the rank of a message that matches
-- without any word of the query, as for one that only excludes words: zero has no logarithm.
-- whole is the query with its last word as a word, and not as the beginning of one as well: what matches it is ranked by
-- it, and what matches only words gets beginning on top, a number so far below zero that it stands behind all of those.
-- A copy whose original is gone counts for its own text alone, as in SearchMessages: its place would otherwise tell of
-- the words the index still has.
select x.message_id,
       (case when hit.whole then 0 else @beginning::double precision end
        + ln(greatest(ts_rank_cd(words.search,
                                 case when hit.whole then cast(@whole::text as tsquery) else cast(@words::text as tsquery) end,
                                 @normalization::integer),
                      @least_rank::real)::double precision) / ln(2::double precision)
        + extract(epoch from m.created_at)::double precision / @half_life_seconds::double precision
       )::double precision as relevance,
       hit.whole::boolean as whole
from message_search x
join messages m on m.space_id = x.space_id and m.id = x.message_id
cross join lateral (
    select case when exists (
        select 1 from message_forwards g
        where g.space_id = m.space_id and g.message_id = m.id and g.cleared_at is null and g.original_id is not null
          and not exists (
              select 1 from messages o
              join conversations p on p.space_id = o.space_id and p.id = o.conversation_id and p.deleted_at is null
              left join message_forwards b on b.space_id = o.space_id and b.message_id = o.id
              where o.space_id = g.space_id and o.id = g.original_id and o.deleted_at is null
                and (g.author_id is not null or b.cleared_at is null)))
        then to_tsvector(nacho_search_config(@search_language),
                         regexp_replace(m.body, '<(?:[@#]&?|:)[0-9a-z-]+>', ' ', 'g'))
        else x.search end as search
    -- Keeps PostgreSQL from asking once for every place that names the words.
    offset 0
) words
cross join lateral (select words.search @@ cast(@whole::text as tsquery) as whole) hit
where x.space_id = @space_id
  and x.message_id = any (@ids::uuid[])
order by relevance desc, x.message_id desc;

-- name: ListSearchHits :many
-- The given messages of a page of a search, in the order they are given, without those of conversations the member does
-- not belong to any more: this statement sees what was written since the one that found them. marked is the text, and
-- that of a message it forwards, with the words that matched between the two characters from mark_start and mark_end;
-- the text of a message that is gone is left out, whether or not a job has cleared the copy (ForwardGone).
select sqlc.embed(m),
       ts_headline(nacho_search_config(@search_language),
                   regexp_replace(m.body || coalesce(E'\n' || w.body, ''), '<[@#]&?[0-9a-z-]+>', ' ', 'g'),
                   cast(@words::text as tsquery),
                   'HighlightAll=true, StartSel=' || @mark_start::text || ', StopSel=' || @mark_end::text)::text as marked
from messages m
join conversations c on c.space_id = m.space_id and c.id = m.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = m.space_id and cm.conversation_id = m.conversation_id and cm.member_id = @member_id
left join message_forwards w
  on w.space_id = m.space_id and w.message_id = m.id
 and (w.original_id is null or exists (
     select 1 from messages o
     join conversations p on p.space_id = o.space_id and p.id = o.conversation_id and p.deleted_at is null
     left join message_forwards b on b.space_id = o.space_id and b.message_id = o.id
     where o.space_id = w.space_id and o.id = w.original_id and o.deleted_at is null
       and (w.author_id is not null or b.cleared_at is null)))
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and m.deleted_at is null
order by array_position(@ids::uuid[], m.id);

-- name: ListMessagesToIndex :many
-- The next messages of a Space for the search index, in the order of their ID.
select id
from messages
where space_id = @space_id
  and id > @after
  and deleted_at is null
order by id
limit @max_rows;

-- name: ListMessagesMissingInIndex :many
-- As ListMessagesToIndex, only those that are not in the search index yet or whose entry does not know about links yet.
select missing.id::uuid as id
from (
    (select m.id
     from messages m
     where m.space_id = @space_id and m.id > @after and m.deleted_at is null and not m.search_indexed
     order by m.id
     limit @max_rows)
    union
    (select x.message_id
     from message_search x
     where x.space_id = @space_id and x.message_id > @after and x.has_link is null
     order by x.message_id
     limit @max_rows)
) missing (id)
order by missing.id
limit @max_rows;

-- name: LockMessagesToIndex :many
-- The messages of a batch with the text they have once nobody else changes them any more: a message that is being
-- edited is waited for, one deleted in the meantime drops out. They are locked in the order of their ID, as everywhere,
-- in a statement before IndexMessages, which relies on that.
select *
from messages
where space_id = @space_id
  and id = any (@ids::uuid[])
  and deleted_at is null
order by id
for no key update;

-- name: MarkMessagesIndexed :exec
update messages
set search_indexed = true
where space_id = @space_id
  and id = any (@ids::uuid[])
  and not search_indexed;

-- name: SpacesToIndex :many
select nacho_spaces_to_index(@max_rows);

-- name: SpacesToFill :many
select nacho_spaces_to_fill(@after, @max_rows);

-- name: TakeSearchToFill :one
-- Up to which message the entries of a Space from before 00108 are in the partitions. The row stays held until the batch
-- is in; there is none if the Space is complete, or somebody else fills it right now. The Space is held first: whoever
-- deletes it for good waits for the batch, and not in the middle of deleting what the batch is about to need.
select u.filled_upto
from spaces s
join search_unfilled u on u.space_id = s.id
where s.id = @space_id
for key share of s
for update of u skip locked;

-- name: ListSearchEntriesToFill :many
select message_id
from message_search
where space_id = @space_id
  and message_id > @after
order by message_id
limit @max_rows;

-- name: FillSearchEntries :exec
-- Copies the entries of the given messages into the partitions. The caller holds the messages, since a statement before
-- this one: nobody changes or deletes an entry between reading it here and the end of the transaction. What the triggers
-- have brought over in the meantime is what this writes again.
select nacho_copy_search(@space_id, @ids::uuid[]);

-- name: NoteSearchFilled :exec
update search_unfilled
set filled_upto = @filled_upto
where space_id = @space_id;

-- name: CompleteSearchToFill :exec
delete from search_unfilled
where space_id = @space_id;
