-- name: GetAccountForExport :one
select id, email, name, locale, notify_browser, notify_push, notify_email, emoji_skin_tone, created_at
from accounts
where id = @id
  and deleted_at is null;

-- name: ListSessionsForExport :many
select identity_provider, created_at, expires_at
from sessions
where account_id = @account_id
  and expires_at > now()
order by created_at, id;

-- name: ListPushSubscriptionsForExport :many
select endpoint, created_at
from push_subscriptions
where account_id = @account_id
order by created_at, session_id;

-- name: ListSpacesForExport :many
-- The Spaces in which the account of the transaction is an active member, by name; including deleted ones
-- that can still be restored. Those removed for good no longer exist.
select s.id, s.slug, s.name, s.deleted_at
from memberships m
join spaces s on s.id = m.space_id
where m.account_id = nacho_account()
  and m.status = 'active'
order by lower(s.name collate name_order), s.id;

-- name: GetMembershipForExport :one
-- With the member's own picture in the Space, if they have one.
select m.id, m.role, m.display_name, m.away, m.created_at, o.media_type as avatar_media_type, o.data as avatar_data
from memberships m
left join member_avatars o on o.space_id = m.space_id and o.member_id = m.id
where m.space_id = @space_id
  and m.id = @id;

-- name: ListConversationsForExport :many
-- Every conversation of the Space that is not deleted, with the membership of @member_id in it, if there is
-- one.
select c.id, c.kind, c.name, c.topic, c.description, c.is_default, c.is_main, c.created_by, c.created_at,
       c.archived_at, cm.joined_at, cm.last_read_seq, cm.notification_level
from conversations c
left join conversation_members cm on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id
where c.space_id = @space_id
  and c.deleted_at is null
order by c.created_at, c.id;

-- name: ListConversationMemberIDs :many
select member_id
from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
order by joined_at, member_id;

-- name: ListMessagesForExport :many
-- One page of the messages and replies in the conversations @conversation_ids that are not deleted; with
-- @author_id only those of this member.
select id, conversation_id, thread_root_id, seq, kind, author_id, body, created_at, edited_at
from messages
where space_id = @space_id
  and conversation_id = any (@conversation_ids::uuid[])
  and deleted_at is null
  and (sqlc.narg('author_id')::uuid is null or author_id = sqlc.narg('author_id'))
  and id > @after
order by id
limit @max_rows;

-- name: ListReactionsForExport :many
-- Who reacted how to the messages @message_ids, in the order of the reactions.
select message_id, emoji, member_id
from reactions
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
order by message_id, created_at, emoji, member_id;

-- name: ListOwnReactionsForExport :many
-- One page of the reactions of @member_id to messages in the conversations @conversation_ids that are not
-- deleted.
select r.message_id, m.conversation_id, r.emoji, r.created_at
from reactions r
join messages m on m.space_id = r.space_id and m.id = r.message_id
where r.space_id = @space_id
  and r.member_id = @member_id
  and m.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and (r.message_id, r.emoji) > (@after_message::uuid, @after_emoji::text)
order by r.message_id, r.emoji
limit @max_rows;

-- name: ListMembersForExport :many
-- One page of all members, including deactivated and former ones. An account that is being deleted no longer
-- gives a name or an address. The picture is the member's own in the Space; that of the account belongs to the account.
select m.id, m.role, m.status, m.display_name, m.created_at,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, a.email,
       o.media_type as avatar_media_type, o.data as avatar_data
from memberships m
left join accounts a on a.id = m.account_id and a.deleted_at is null
left join member_avatars o on o.space_id = m.space_id and o.member_id = m.id
where m.space_id = @space_id
  and m.id > @after
order by m.id
limit @max_rows;

-- name: ListAuditEventsForExport :many
select id, actor_id, action, target_type, target_id, data, created_at
from audit_events
where space_id = @space_id
  and id > @after
order by id
limit @max_rows;
