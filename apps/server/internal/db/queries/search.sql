-- name: IndexMessages :exec
-- Schreibt den Suchindex der genannten Nachrichten neu: den Text ohne die Kennungen von Mentions und
-- Channels (internal/chat/mentions.go), dazu die Namen der Dateien, einmal wie geschrieben und einmal an
-- ihren Trennzeichen zerlegt. Ohne das zweite fände „bericht“ die Datei „bericht_final.pdf“ nicht: Die
-- Volltextsuche liest einen Dateinamen als ein Wort.
-- Die Sprache gilt, wie der Space sie beim Schreiben hat, nicht wie zu Beginn der Transaktion: Ein
-- Sprachwechsel, der dazwischen festgeschrieben wird, gilt schon (Spezifikation 3.12).
-- Die Nachrichten werden gesperrt, bevor ihre Zeile im Index geschrieben wird, in der Reihenfolge ihrer ID:
-- dieselbe Reihenfolge wie beim Bearbeiten und Löschen (erst die Nachricht, dann der Index). Wer gerade
-- bearbeitet oder löscht, wird abgewartet, danach liest PostgreSQL den neuesten Stand; eine inzwischen
-- gelöschte Nachricht fällt heraus. Ein Job, der danach markiert, was im Index steht
-- (MarkMessagesIndexed), hält die Zeilen damit schon so fest, wie er sie ändert.
insert into message_search (space_id, message_id, search)
select m.space_id, m.id,
       to_tsvector(nacho_search_config(s.search_language),
                   regexp_replace(m.body, '<[@#][0-9a-z-]+>', ' ', 'g') || ' ' || n.names || ' ' ||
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
-- Nachrichten, deren Text oder Dateinamen zur Anfrage passen, die jüngste zuerst; nur aus Konversationen,
-- denen das Mitglied angehört. before_id ist die letzte Nachricht der vorigen Seite. marked ist der Text mit
-- den Wörtern, die gepasst haben, zwischen den beiden Zeichen aus mark_start und mark_end; er entsteht nur
-- für die Zeilen der Seite.
select sqlc.embed(m),
       ts_headline(nacho_search_config(@search_language),
                   regexp_replace(m.body, '<[@#][0-9a-z-]+>', ' ', 'g'),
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
-- Die nächsten Nachrichten eines Space für den Suchindex, in der Reihenfolge ihrer ID: alle, oder nur die,
-- die noch nicht darin stehen.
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
