-- name: InsertAuditEvent :exec
insert into audit_events (space_id, id, actor_id, action, target_type, target_id, data)
values (@space_id, @id, sqlc.narg('actor_id'), @action, @target_type, sqlc.narg('target_id'), @data);

-- name: CountAuditEventsSince :one
select count(*)
from audit_events
where space_id = @space_id
  and action = any (@actions::text[])
  and created_at > @since;
