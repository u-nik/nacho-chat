-- name: UpsertAccount :one
-- Der erste Login legt den Account an; jeder weitere gleicht die Adresse ab. Den Namen aus dem ID-Token
-- übernimmt nur ein Account, der noch keinen hat.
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
returning id;

-- name: GetAccount :one
select id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id
from accounts
where id = @id;

-- name: UpdateAccountProfile :one
-- Liefert keine Zeile, wenn version nicht mehr der gelesene Stand ist.
update accounts
set name           = coalesce(sqlc.narg('name'), name),
    locale         = coalesce(sqlc.narg('locale'), locale),
    notify_browser = coalesce(sqlc.narg('notify_browser'), notify_browser),
    notify_push    = coalesce(sqlc.narg('notify_push'), notify_push),
    notify_email   = coalesce(sqlc.narg('notify_email'), notify_email),
    version        = version + 1,
    updated_at     = now()
where id = @id
  and version = @version
returning id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id;

-- name: UpdateAccountEmail :exec
update accounts
set email      = @email,
    version    = version + 1,
    updated_at = now()
where id = @id
  and email is distinct from @email;

-- name: AccountExistsWithEmail :one
select exists (select 1 from accounts where lower(email) = lower(@email::text));

-- name: LockAccount :one
-- Reiht hintereinander, was die Zahl der Spaces eines Accounts ändert (anlegen, beitreten).
select id, email, name, locale
from accounts
where id = @id
for update;

-- name: GetLocaleByEmail :one
-- Die Sprache, in der jemand E-Mails lesen will, soweit ein Account mit dieser Adresse es festlegt.
select locale
from accounts
where lower(email) = lower(@email::text)
order by id
limit 1;
