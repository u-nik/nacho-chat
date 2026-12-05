-- name: NextMessageSeq :one
-- Vergibt die nächste Sequenznummer; die Zeile der Konversation ist dabei gesperrt, die Folge bleibt lückenlos.
update conversations
set last_seq = last_seq + 1
where space_id = @space_id
  and id = @id
returning last_seq;

-- name: CreateMessage :one
insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body)
values (@space_id, @id, @conversation_id, @seq, @author_id, @client_id, @body)
returning *;

-- name: GetMessageByClientID :one
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and author_id = @author_id
  and client_id = @client_id;

-- name: GetMessage :one
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id;

-- name: LockMessage :one
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id
for update;

-- name: UpdateMessageBody :one
update messages
set body      = @body,
    edited_at = now()
where space_id = @space_id
  and id = @id
returning *;

-- name: MarkMessageDeleted :one
-- Der Text verschwindet sofort; die Zeile bleibt als Platzhalter in der Sequenz.
update messages
set body       = '',
    deleted_at = now()
where space_id = @space_id
  and id = @id
returning *;

-- name: ListMessagesBefore :many
-- Rückwärts von before; die Anwendung dreht die Seite wieder um.
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and seq < @before
order by seq desc
limit @max_rows;

-- name: ListMessagesAfter :many
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and seq > @after
order by seq
limit @max_rows;

-- name: ListMemberRefs :many
-- Namen zu Mitglieds-IDs, etwa für die Verfasser einer Seite des Verlaufs.
select m.id, m.status,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = any (@ids::uuid[]);
