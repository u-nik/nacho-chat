-- name: HoldAuthor :one
-- Holds the account of somebody who edits a message, before anything else the edit locks: what is kept refers to it.
-- Its deletion waits for the edit, as whatever else takes LockAccount does; other edits of the person and changes to the
-- account go on. An account whose deletion has begun returns no row.
select id
from accounts
where id = @id
  and deleted_at is null
for key share;

-- name: KeepMessageVersion :one
-- Keeps what a message said until now, before its author's edit replaces it, and returns its number. The account of the
-- author and the message are held.
insert into message_versions (space_id, message_id, account_id, number, body, via, applied_at)
values (@space_id, @message_id, @account_id,
        (select coalesce(max(v.number), 0) + 1
         from message_versions v
         where v.space_id = @space_id
           and v.message_id = @message_id),
        @body, sqlc.narg('via'), @applied_at)
returning number;

-- name: DropMessageVersions :exec
-- What goes beyond the limit: the earlier texts of a message from the second up to up_to. The first one stays. The
-- message is held.
delete from message_versions
where space_id = @space_id
  and message_id = @message_id
  and number > 1
  and number <= @up_to;

-- name: ListMessageVersions :many
-- Every text of a message that is there, the newest first: the one it says now (current), and what was kept of before.
-- One statement reads both: with an edit between two, a text would be there twice or not at all.
select t.number::integer as number, t.body::text as body, t.via, t.applied_at::timestamptz as applied_at, t.current::boolean as current
from (
    select (select coalesce(max(l.number), 0) + 1
            from message_versions l
            where l.space_id = m.space_id
              and l.message_id = m.id) as number,
           m.body, m.via, coalesce(m.edited_at, m.created_at) as applied_at, true as current
    from messages m
    where m.space_id = @space_id
      and m.id = @message_id
      and m.deleted_at is null
    union all
    select v.number, v.body, v.via, v.applied_at, false as current
    from message_versions v
    where v.space_id = @space_id
      and v.message_id = @message_id
) t
order by t.number desc;

-- name: LockMessagesWithVersions :many
-- The messages of the Space that have earlier texts of an account, held in the order of their ID before those go.
select m.id
from messages m
where m.space_id = @space_id
  and m.id in (select v.message_id from message_versions v where v.space_id = @space_id and v.account_id = @account_id)
order by m.id
for no key update;

-- name: DeleteVersionsOfAccount :exec
-- The messages are held.
delete from message_versions
where space_id = @space_id
  and account_id = @account_id;

-- name: ListOwnMessageVersionsForExport :many
-- One page of the earlier texts of what @author_id wrote in the conversations @conversation_ids and that is not deleted,
-- the oldest text of a message first.
select v.message_id, m.conversation_id, v.number, v.body, v.via, v.applied_at
from message_versions v
join messages m on m.space_id = v.space_id and m.id = v.message_id
where v.space_id = @space_id
  and m.author_id = @author_id
  and m.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and (v.message_id, v.number) > (@after_message::uuid, @after_number::integer)
order by v.message_id, v.number
limit @max_rows;
