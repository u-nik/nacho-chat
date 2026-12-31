-- name: EnsureAccount :one
-- The account with a confirmed address, created unless one carries it already: for the load test (internal/loadtest),
-- which signs its members in without the pages of the sign-in. An account whose deletion has begun counts for none.
insert into accounts (id, email, name, email_confirmed_at)
values (@id, @email, @name, now())
on conflict (lower(email)) where deleted_at is null and email <> '' do update
    set email = accounts.email
returning id;

-- name: GetAccount :one
select id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id,
       emoji_skin_tone, notify_sound, color_scheme, time_zone, time_zone_chosen, quiet, show_local_time, show_seen
from accounts
where id = @id;

-- name: GetMailRecipient :one
-- Where an email to the account would go. An account that is being deleted gets none any more.
select id, email, locale
from accounts
where id = @id
  and deleted_at is null;

-- name: UpdateAccountProfile :one
-- Returns no row if version is no longer the state that was read.
update accounts
set name             = coalesce(sqlc.narg('name'), name),
    locale           = coalesce(sqlc.narg('locale'), locale),
    notify_browser   = coalesce(sqlc.narg('notify_browser'), notify_browser),
    notify_push      = coalesce(sqlc.narg('notify_push'), notify_push),
    notify_email     = coalesce(sqlc.narg('notify_email'), notify_email),
    emoji_skin_tone  = coalesce(sqlc.narg('emoji_skin_tone'), emoji_skin_tone),
    notify_sound     = coalesce(sqlc.narg('notify_sound'), notify_sound),
    color_scheme     = coalesce(sqlc.narg('color_scheme'), color_scheme),
    time_zone        = coalesce(sqlc.narg('time_zone'), time_zone),
    time_zone_chosen = coalesce(sqlc.narg('time_zone_chosen'), time_zone_chosen),
    quiet            = coalesce(sqlc.narg('quiet')::jsonb, quiet),
    show_local_time  = coalesce(sqlc.narg('show_local_time'), show_local_time),
    show_seen        = coalesce(sqlc.narg('show_seen'), show_seen),
    seen_resets      = seen_resets + (show_seen and not coalesce(sqlc.narg('show_seen'), show_seen))::integer,
    version          = version + 1,
    updated_at       = now()
where id = @id
  and version = @version
returning id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id,
          emoji_skin_tone, notify_sound, color_scheme, time_zone, time_zone_chosen, quiet, show_local_time, show_seen;

-- name: AccountExistsWithEmail :one
select exists (select 1 from accounts where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8") and deleted_at is null);

-- name: ListAccountsWithEmail :many
-- The accounts invitations by email are addressed to. The sign-in confirmed the address of each (specification
-- 5.3); an account whose deletion has begun is left out. An address belongs to one account (accounts_email_key), so
-- there are at most as many as addresses.
select id
from accounts
where lower(email) in (select lower(invited collate "pg_c_utf8") from unnest(@emails::text[]) as invited)
  and deleted_at is null
order by id;

-- name: LockAccount :one
-- Serializes what changes the number of Spaces of an account (create, join, restore), and the deletion of the
-- account after it. An account whose deletion has begun returns no row: a request that got past the sign-in
-- check before and waited for the lock no longer makes it a member anywhere.
select id, email, name, locale
from accounts
where id = @id
  and deleted_at is null
for update;

-- name: LockAccountQuiet :one
-- By which rules the account is quiet (internal/quiet), held for a change that follows from what they say: the pause of
-- a status (specification 3.13).
select id, time_zone, quiet
from accounts
where id = @id
  and deleted_at is null
for no key update;

-- name: SetAccountQuiet :exec
-- The version goes along: whoever has read the account before does not write the old rules back.
update accounts
set quiet      = @quiet::jsonb,
    version    = version + 1,
    updated_at = now()
where id = @id;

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
returning id;

-- name: GetAccountBeingDeleted :one
-- The account whose deletion has begun; no row if it no longer exists.
select deleted_at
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
