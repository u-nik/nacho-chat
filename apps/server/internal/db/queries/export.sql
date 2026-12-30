-- name: GetAccountForExport :one
select id, email, name, locale, notify_browser, notify_push, notify_email, emoji_skin_tone, notify_sound, color_scheme,
       time_zone, time_zone_chosen, quiet, show_local_time, created_at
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
select m.id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions,
       m.status, m.display_name, m.title, m.phone, m.away, m.colors, m.created_at, m.activity_visited_at, o.media_type as avatar_media_type,
       o.data as avatar_data,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated
from memberships m
left join member_avatars o on o.space_id = m.space_id and o.member_id = m.id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.id = @id;

-- name: ListConversationsForExport :many
-- Every conversation of the Space that is not deleted, with the membership of @member_id in it, if there is
-- one.
select c.id, c.kind, c.name, c.topic, c.description, c.is_default, c.is_main, c.created_by, c.created_at,
       c.archived_at, c.posting_restricted, c.replies_restricted, c.retention_own, c.retention_days, c.retention_before_own,
       c.retention_before_days, c.retention_from, cm.joined_at, cm.last_read_seq, cm.notification_level, cm.may_post, cm.favorite
from conversations c
left join conversation_members cm on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id
where c.space_id = @space_id
  and c.deleted_at is null
order by c.created_at, c.id;

-- name: ListConversationMemberIDs :many
-- Who belongs to the conversation, and who of them is named to post there.
select member_id, may_post
from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
order by joined_at, member_id;

-- name: ListMessagesForExport :many
-- One page of the messages and replies in the conversations @conversation_ids that are not deleted; with
-- @author_id only those of this member.
select id, conversation_id, thread_root_id, seq, conversation_seq, kind, author_id, body, created_at, edited_at, via,
       priority, acknowledgement_requested
from messages
where space_id = @space_id
  and conversation_id = any (@conversation_ids::uuid[])
  and deleted_at is null
  and (sqlc.narg('author_id')::uuid is null or author_id = sqlc.narg('author_id'))
  and id > @after
order by id
limit @max_rows;

-- name: ListReactionsForExport :many
-- Who reacted how to the messages @message_ids, in the order of the reactions. As everywhere, two spellings of
-- an emoji are one, under the spelling that arrived first, and a member who gave both appears once
-- (SummarizeReactions).
select x.message_id, x.shown::text as emoji, x.member_id
from (
    select k.message_id, k.member_id, k.created_at, k.emoji_key,
           first_value(k.emoji) over (partition by k.message_id, k.emoji_key order by k.created_at, k.emoji) as shown,
           row_number() over (partition by k.message_id, k.emoji_key, k.member_id order by k.created_at, k.emoji) as nth
    from (
        select message_id, member_id, created_at, emoji, coalesce(emoji_key, nacho_emoji_key(emoji))::text as emoji_key
        from reactions
        where space_id = @space_id
          and message_id = any (@message_ids::uuid[])
    ) k
) x
where x.nth = 1
order by x.message_id, x.created_at, x.emoji_key, x.member_id;

-- name: ListOwnReactionsForExport :many
-- One page of the reactions of @member_id to messages in the conversations @conversation_ids that are not
-- deleted: one per message and emoji, under the spelling the message carries it with. The page goes by the key
-- of the emoji, which stays when the job reaction_keys rewrites a spelling.
select r.message_id, m.conversation_id, r.created_at,
       coalesce(r.emoji_key, nacho_emoji_key(r.emoji))::text as emoji_key,
       (select f.emoji
        from reactions f
        where f.space_id = r.space_id
          and f.message_id = r.message_id
          and coalesce(f.emoji_key, nacho_emoji_key(f.emoji)) = coalesce(r.emoji_key, nacho_emoji_key(r.emoji))
        order by f.created_at, f.emoji
        limit 1)::text as emoji
from reactions r
join messages m on m.space_id = r.space_id and m.id = r.message_id
where r.space_id = @space_id
  and r.member_id = @member_id
  and m.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and (r.message_id, coalesce(r.emoji_key, nacho_emoji_key(r.emoji))) > (@after_message::uuid, @after_key::text)
  and not exists (
      select 1 from reactions earlier
      where earlier.space_id = r.space_id
        and earlier.message_id = r.message_id
        and earlier.member_id = r.member_id
        and coalesce(earlier.emoji_key, nacho_emoji_key(earlier.emoji)) = coalesce(r.emoji_key, nacho_emoji_key(r.emoji))
        and (earlier.created_at, earlier.emoji) < (r.created_at, r.emoji)
  )
order by r.message_id, coalesce(r.emoji_key, nacho_emoji_key(r.emoji))
limit @max_rows;

-- name: ListAcknowledgementsForExport :many
-- Who has acknowledged which of the messages @message_ids, in the order they did.
select message_id, member_id, acknowledged_at
from message_acknowledgements
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
order by message_id, acknowledged_at, member_id;

-- name: ListOwnAcknowledgementsForExport :many
-- One page of what @member_id has acknowledged in the conversations @conversation_ids, by time, on messages that are not
-- deleted; after_at and after_message are the last entry of the previous page.
select k.message_id, m.conversation_id, k.acknowledged_at
from message_acknowledgements k
join messages m on m.space_id = k.space_id and m.id = k.message_id
where k.space_id = @space_id
  and k.member_id = @member_id
  and m.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and (k.acknowledged_at, k.message_id) > (@after_at::timestamptz, @after_message::uuid)
order by k.acknowledged_at, k.message_id
limit @max_rows;

-- name: ListMembersForExport :many
-- One page of all members, including deactivated and former ones. An account that is being deleted no longer
-- gives a name or an address, and neither it nor a former member a title or a phone number. The picture is the
-- member's own in the Space; that of the account belongs to the account.
select m.id, m.kind, m.role, m.role_id, m.status, m.display_name,
       (case when a.id is not null and m.status <> 'removed' then m.title else '' end)::text as title,
       (case when a.id is not null and m.status <> 'removed' then m.phone else '' end)::text as phone, m.created_at,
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
