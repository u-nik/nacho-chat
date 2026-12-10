-- Pinned messages (specification 3.18). A pin of a deleted message counts nowhere: deleting removes the pin,
-- and one that a pod of the previous release left behind stays out of every read.

-- name: IsMessagePinned :one
select exists (
    select 1 from pinned_messages
    where space_id = @space_id
      and message_id = @message_id
);

-- name: PinMessage :execrows
insert into pinned_messages (space_id, conversation_id, message_id, pinned_by)
values (@space_id, @conversation_id, @message_id, @pinned_by)
on conflict do nothing;

-- name: UnpinMessage :execrows
delete from pinned_messages
where space_id = @space_id
  and message_id = @message_id;

-- name: CountPins :one
-- How many messages of the conversation are pinned; the caller holds the conversation for the limit.
select count(*)
from pinned_messages p
join messages m on m.space_id = p.space_id and m.id = p.message_id
where p.space_id = @space_id
  and p.conversation_id = @conversation_id
  and m.deleted_at is null;

-- name: CountPinsOfConversations :many
-- How many messages each of the conversations has pinned; a conversation without a pin is not in the result.
select p.conversation_id, count(*)::bigint as pins
from pinned_messages p
join messages m on m.space_id = p.space_id and m.id = p.message_id
where p.space_id = @space_id
  and p.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
group by p.conversation_id;

-- name: ListPinsOfMessages :many
-- Who pinned which of the messages and when.
select message_id, pinned_by, pinned_at
from pinned_messages
where space_id = @space_id
  and message_id = any (@message_ids::uuid[]);

-- name: ListPinnedMessages :many
-- The pinned messages and replies of a conversation, the newest pin first. before_at and before_id are the last
-- entry of the previous page.
select sqlc.embed(m), p.pinned_at
from pinned_messages p
join messages m on m.space_id = p.space_id and m.id = p.message_id
where p.space_id = @space_id
  and p.conversation_id = @conversation_id
  and m.deleted_at is null
  and (p.pinned_at, p.message_id) < (@before_at::timestamptz, @before_id::uuid)
order by p.pinned_at desc, p.message_id desc
limit @max_rows;

-- name: ListPinsForExport :many
-- The pins of a conversation for the export of its Space, the newest first; at most MaxPinsPerConversation.
select p.message_id, p.pinned_by, p.pinned_at
from pinned_messages p
join messages m on m.space_id = p.space_id and m.id = p.message_id
where p.space_id = @space_id
  and p.conversation_id = @conversation_id
  and m.deleted_at is null
order by p.pinned_at desc, p.message_id desc;

-- name: ListOwnPinsForExport :many
-- One page of the pins @member_id set on messages in the conversations @conversation_ids that are not deleted.
select p.message_id, p.conversation_id, p.pinned_at
from pinned_messages p
join messages m on m.space_id = p.space_id and m.id = p.message_id
where p.space_id = @space_id
  and p.pinned_by = @member_id
  and p.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and p.message_id > @after_message
order by p.message_id
limit @max_rows;
