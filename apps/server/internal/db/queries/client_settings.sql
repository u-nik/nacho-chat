-- name: GetClientSetting :one
select key, value, version, updated_at
from client_settings
where account_id = @account_id
  and key = @key;

-- name: LockAccountSettings :one
-- Serializes the new keys of an account, so that two at once cannot pass the limit together. An account whose
-- deletion has begun returns no row.
select id
from accounts
where id = @id
  and deleted_at is null
for no key update;

-- name: CountClientSettings :one
select count(*)
from client_settings
where account_id = @account_id;

-- name: InsertClientSetting :one
insert into client_settings (account_id, key, value)
values (@account_id, @key, @value)
returning key, value, version, updated_at;

-- name: UpdateClientSetting :one
-- Returns no row if version is no longer the state that was read, or nothing is stored under the key.
update client_settings
set value      = @value,
    version    = version + 1,
    updated_at = now()
where account_id = @account_id
  and key = @key
  and version = @version
returning key, value, version, updated_at;

-- name: ListClientSettingsForExport :many
select key, value, updated_at
from client_settings
where account_id = @account_id
order by key;
