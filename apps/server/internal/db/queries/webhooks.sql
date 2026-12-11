-- name: CreateIncomingWebhook :exec
insert into incoming_webhooks (space_id, id, conversation_id, member_id, secret_hash, mention_channel, created_by)
values (@space_id, @id, @conversation_id, @member_id, @secret_hash, @mention_channel, @created_by);

-- name: CountActiveIncomingWebhooks :one
-- The webhooks of a channel that are not revoked. The caller holds the lock of the channel.
select count(*)
from incoming_webhooks
where space_id = @space_id
  and conversation_id = @conversation_id
  and revoked_at is null;

-- name: GetIncomingWebhook :one
-- One webhook of a channel, revoked ones included, whether its bot is in the channel and whether the channel takes
-- messages, which an archived one does not.
select w.id, w.conversation_id, w.member_id, w.mention_channel, w.created_by, w.created_at, w.reissued_at,
       w.revoked_at,
       exists (select 1
               from conversation_members cm
               where cm.space_id = w.space_id
                 and cm.conversation_id = w.conversation_id
                 and cm.member_id = w.member_id)::boolean as bot_in_channel,
       (c.archived_at is null)::boolean as channel_open
from incoming_webhooks w
join conversations c on c.space_id = w.space_id and c.id = w.conversation_id
where w.space_id = @space_id
  and w.conversation_id = @conversation_id
  and w.id = @id;

-- name: ListIncomingWebhooks :many
-- The webhooks of a channel: the ones not revoked first, then the revoked ones, each the newest first. The same
-- columns as GetIncomingWebhook.
select w.id, w.conversation_id, w.member_id, w.mention_channel, w.created_by, w.created_at, w.reissued_at,
       w.revoked_at,
       exists (select 1
               from conversation_members cm
               where cm.space_id = w.space_id
                 and cm.conversation_id = w.conversation_id
                 and cm.member_id = w.member_id)::boolean as bot_in_channel,
       (c.archived_at is null)::boolean as channel_open
from incoming_webhooks w
join conversations c on c.space_id = w.space_id and c.id = w.conversation_id
where w.space_id = @space_id
  and w.conversation_id = @conversation_id
order by (w.revoked_at is not null), w.created_at desc, w.id desc
limit @max_rows;

-- name: LockIncomingWebhook :one
-- A webhook of a channel that is about to be revoked or reissued.
select id, revoked_at
from incoming_webhooks
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id
for update;

-- name: RevokeIncomingWebhook :exec
update incoming_webhooks
set revoked_at = now()
where space_id = @space_id
  and id = @id
  and revoked_at is null;

-- name: ReissueIncomingWebhook :exec
-- A new secret: the address with the old one no longer posts.
update incoming_webhooks
set secret_hash = @secret_hash,
    reissued_at = now()
where space_id = @space_id
  and id = @id
  and revoked_at is null;

-- name: IncomingWebhookOf :one
-- The webhook an address names, with the hash of its secret, before anybody knows its Space
-- (nacho_incoming_webhook); nothing for one that is revoked or whose bot is out of the channel or gone. An archived
-- channel is found: sending refuses it with conversation_archived.
select space_id, id, conversation_id, member_id, secret_hash, mention_channel
from nacho_incoming_webhook(@id::uuid);
