-- What platform admins see and do (specification 3.37). The schema answers each question through a function of its own,
-- which returns these columns and no others. Of a function, sqlc does not know which columns can be null: a time that is
-- not there is the epoch.

-- name: ListPlatformSpaces :many
-- A page of the Spaces of the installation, the newest first; before_id is the last one of the previous page. wanted
-- asks for one Space, search for those whose name or slug contains it.
select space_id::uuid as space_id, name::text as name, slug::text as slug, plan::text as plan,
       created_at::timestamptz as created_at,
       coalesce(deleted_at, to_timestamp(0))::timestamptz as deleted_at,
       coalesce(purge_at, to_timestamp(0))::timestamptz as purge_at,
       coalesce(purge_started_at, to_timestamp(0))::timestamptz as purge_started_at,
       coalesce(suspended_at, to_timestamp(0))::timestamptz as suspended_at,
       coalesce(suspension_reason, '')::text as suspension_reason,
       members::integer as members, guests::integer as guests, storage_used::bigint as storage_used,
       coalesce(last_message_at, to_timestamp(0))::timestamptz as last_message_at
from nacho_platform_spaces(sqlc.narg('wanted')::uuid, @search::text, sqlc.narg('before_id')::uuid,
                           @uploading_since::timestamptz, @max_rows::integer);

-- name: ListPlatformSpaceOwners :many
select name::text as name, email::text as email
from nacho_platform_space_owners(@space_id::uuid);

-- name: GetPlatformAccount :one
-- No row without an account with this address.
select account_id::uuid as account_id, coalesce(last_signed_in_at, to_timestamp(0))::timestamptz as last_signed_in_at,
       spaces::integer as spaces
from nacho_platform_account(@email::text);

-- name: InsertPlatformAuditEvent :exec
insert into platform_audit_events (id, actor_id, action, target_type, target_id, data)
values (@id, @actor_id, @action, @target_type, sqlc.narg('target_id'), @data);

-- name: RemoveOldPlatformAuditEvents :one
select nacho_remove_old_platform_events(@created_before, @max_rows)::integer as removed;
