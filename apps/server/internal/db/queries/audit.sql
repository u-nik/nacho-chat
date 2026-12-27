-- name: InsertAuditEvent :exec
insert into audit_events (space_id, id, actor_id, action, target_type, target_id, data)
values (@space_id, @id, sqlc.narg('actor_id'), @action, @target_type, sqlc.narg('target_id'), @data);

-- name: InsertAuditEvents :exec
-- One entry per target for the same action; ids and target_ids go in pairs.
insert into audit_events (space_id, id, actor_id, action, target_type, target_id, data)
select @space_id, unnest(@ids::uuid[]), sqlc.narg('actor_id')::uuid, @action::text, @target_type::text,
       unnest(@target_ids::uuid[]), @data::jsonb;

-- name: CountAuditEventsSince :one
select count(*)
from audit_events
where space_id = @space_id
  and action = any (@actions::text[])
  and created_at > @since;

-- name: ListAuditEvents :many
-- A page of the audit log, the newest entry first. before_at and before_id are the position of the last entry
-- of the previous page; without them the page starts with the newest entry. No actions means every action.
-- The index on Space and time serves the order and the time span.
select id, actor_id, action, target_type, target_id, data, created_at
from audit_events
where space_id = @space_id
  and (sqlc.narg('before_at')::timestamptz is null
       or (created_at, id) < (sqlc.narg('before_at')::timestamptz, @before_id::uuid))
  and (coalesce(cardinality(@actions::text[]), 0) = 0 or action = any (@actions::text[]))
  and (sqlc.narg('actor_id')::uuid is null or actor_id = sqlc.narg('actor_id'))
  and (sqlc.narg('since')::timestamptz is null or created_at >= sqlc.narg('since'))
  and (sqlc.narg('until')::timestamptz is null or created_at < sqlc.narg('until'))
order by created_at desc, id desc
limit @max_rows;

-- name: ListAuditMembers :many
-- Members that entries of the audit log name, as they are now: removed ones as well, whose entry stays.
select m.id, m.display_name, coalesce(a.name, '') as account_name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = any (@ids::uuid[]);

-- name: ListAuditConversations :many
-- Conversations that entries of the audit log name, as they are now, and whether @member_id belongs to them.
select c.id, c.kind, c.name, c.deleted_at,
       exists (select 1 from conversation_members cm
               where cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id) as joined
from conversations c
where c.space_id = @space_id
  and c.id = any (@ids::uuid[]);

-- name: ListAuditInvitations :many
-- Invitations that entries of the audit log name, as long as they have not been cleaned up; open as in
-- ListOpenInvitations.
select id, kind, coalesce(email, '') as email,
       (revoked_at is null and expires_at > now() and (max_uses is null or uses < max_uses))::boolean as open
from invitations
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListAuditMessages :many
-- Messages that entries of the audit log name, with their conversation; a deleted one keeps its place.
select id, conversation_id
from messages
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListAuditFiles :many
-- Files that entries of the audit log name, with where they are.
select id, conversation_id, message_id, uploader_id, name, deleted_at
from files
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListAuditGroups :many
-- User groups that entries of the audit log name, as long as they exist; a group goes by its handle.
select id, handle
from user_groups
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListAuditRoles :many
-- Roles of the Space that entries of the audit log name, as long as they exist.
select id, name
from space_roles
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListAuditTokens :many
-- Tokens of bots that entries of the audit log name, also revoked ones: the row of a token stays. A token goes by
-- its name; its secret is in no table.
select id, name
from api_tokens
where space_id = @space_id
  and id = any (@ids::uuid[]);
