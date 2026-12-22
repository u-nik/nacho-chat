-- name: UpsertAccount :one
-- The first sign-in creates the account; every later one reconciles the address. Only an account that has no
-- name yet takes the name from the ID token. An account whose deletion has begun returns no row: it no longer
-- signs in.
insert into accounts (id, keycloak_id, email, name)
values (@id, @keycloak_id, @email, @name)
on conflict (keycloak_id) do update
    set email      = excluded.email,
        name       = case when accounts.name = '' then excluded.name else accounts.name end,
        version    = accounts.version
            + case when accounts.email is distinct from excluded.email
                       or (accounts.name = '' and excluded.name <> '') then 1 else 0 end,
        updated_at = case when accounts.email is distinct from excluded.email
                              or (accounts.name = '' and excluded.name <> '') then now() else accounts.updated_at end
    where accounts.deleted_at is null
returning id;

-- name: GetAccount :one
select id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id,
       emoji_skin_tone, notify_sound, color_scheme
from accounts
where id = @id;

-- name: GetMailRecipient :one
-- Where an email to the account would go. An account that is being deleted gets none any more.
select id, email, locale, keycloak_id
from accounts
where id = @id
  and deleted_at is null;

-- name: UpdateAccountProfile :one
-- Returns no row if version is no longer the state that was read.
update accounts
set name            = coalesce(sqlc.narg('name'), name),
    locale          = coalesce(sqlc.narg('locale'), locale),
    notify_browser  = coalesce(sqlc.narg('notify_browser'), notify_browser),
    notify_push     = coalesce(sqlc.narg('notify_push'), notify_push),
    notify_email    = coalesce(sqlc.narg('notify_email'), notify_email),
    emoji_skin_tone = coalesce(sqlc.narg('emoji_skin_tone'), emoji_skin_tone),
    notify_sound    = coalesce(sqlc.narg('notify_sound'), notify_sound),
    color_scheme    = coalesce(sqlc.narg('color_scheme'), color_scheme),
    version         = version + 1,
    updated_at      = now()
where id = @id
  and version = @version
returning id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id,
          emoji_skin_tone, notify_sound, color_scheme;

-- name: UpdateAccountEmail :exec
-- The copy of the address follows Keycloak. Before, ReleaseEmailOfOthers takes it from another account whose copy
-- still carries it: an address belongs to one account (accounts_email_key).
update accounts
set email      = @email,
    version    = version + 1,
    updated_at = now()
where id = @id
  and email is distinct from @email;

-- name: ReleaseEmailOfOthers :exec
-- Keycloak has confirmed the address for the person behind keycloak_id: another account whose copy still carries it,
-- one whose person changed the address at Keycloak or was deleted there, gives it up and carries none until Keycloak
-- tells it its own (specification 5.3). Only while Keycloak runs.
update accounts
set email      = '',
    version    = version + 1,
    updated_at = now()
where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and email <> ''
  and deleted_at is null
  and keycloak_id <> @keycloak_id;

-- name: AccountExistsWithEmail :one
select exists (select 1 from accounts where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8") and deleted_at is null);

-- name: ListAccountsWithEmail :many
-- The accounts an invitation by email is addressed to. Keycloak verified the address of each before it signed
-- in (specification 5.3); an account whose deletion has begun is left out. Keycloak holds an address once, so
-- there is one at most, unless the copy of a changed address is not yet up to date.
select id
from accounts
where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and deleted_at is null
order by id
limit 10;

-- name: LockAccount :one
-- Serializes what changes the number of Spaces of an account (create, join, restore), and the deletion of the
-- account after it. An account whose deletion has begun returns no row: a request that got past the sign-in
-- check before and waited for the lock no longer makes it a member anywhere.
select id, email, name, locale
from accounts
where id = @id
  and deleted_at is null
for update;

-- name: GetLocaleByEmail :one
-- The language in which someone wants to read emails, as far as an account with this address sets it.
select locale
from accounts
where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and deleted_at is null
order by id
limit 1;

-- name: MarkAccountDeleted :one
-- Begins the deletion (specification 3.1): from now on the account no longer signs in and no longer counts
-- anywhere as Owner. The job account_delete does the rest.
update accounts
set deleted_at = now(),
    version    = version + 1,
    updated_at = now()
where id = @id
  and deleted_at is null
returning keycloak_id;

-- name: GetAccountBeingDeleted :one
-- The account whose deletion has begun; no row if it no longer exists.
select keycloak_id, deleted_at
from accounts
where id = @id;

-- name: ListAccountsNotBeingDeleted :many
-- Which of these accounts exist without their deletion having begun. For accounts whose deletion the object
-- storage knows about, this means: the database has been rebuilt to a point in time before it
-- (specification 7.4).
select id
from accounts
where id = any (@ids::uuid[])
  and deleted_at is null
order by id;

-- name: DeleteAccount :one
select nacho_delete_account(@id);
