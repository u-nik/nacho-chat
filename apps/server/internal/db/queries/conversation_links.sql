-- The links below the header of a conversation (specification 3.33). Whoever changes one holds the conversation, and
-- behind that lock nothing about the others changes: the limit is counted there, and the places are numbered anew.

-- name: ListConversationLinks :many
-- The links of a conversation in their order; at most MaxLinksPerConversation, so without pages.
select *
from conversation_links
where space_id = @space_id
  and conversation_id = @conversation_id
order by position, id;

-- name: GetConversationLink :one
select *
from conversation_links
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id;

-- name: CreateConversationLink :one
insert into conversation_links (space_id, id, conversation_id, title, url, emoji, position, created_by)
values (@space_id, @id, @conversation_id, @title, @url, @emoji, @position, @created_by)
returning *;

-- name: UpdateConversationLink :one
update conversation_links
set title   = @title,
    url     = @url,
    emoji   = @emoji,
    version = version + 1
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id
returning *;

-- name: OrderConversationLinks :exec
-- Numbers the links of a conversation in the order of @ids from 0.
update conversation_links l
set position = placed.ordinality - 1
from unnest(@ids::uuid[]) with ordinality as placed (id, ordinality)
where l.space_id = @space_id
  and l.conversation_id = @conversation_id
  and l.id = placed.id;

-- name: DeleteConversationLink :execrows
delete from conversation_links
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id;

-- name: ListOwnConversationLinksForExport :many
-- One page of the links @member_id added to the conversations @conversation_ids.
select *
from conversation_links
where space_id = @space_id
  and created_by = @member_id
  and conversation_id = any (@conversation_ids::uuid[])
  and id > @after_id
order by id
limit @max_rows;
