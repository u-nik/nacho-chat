-- name: UpsertAccount :one
-- Der erste Login legt den Account an; jeder weitere gleicht die Adresse ab. Den Namen aus dem ID-Token
-- übernimmt nur ein Account, der noch keinen hat. Ein Account, dessen Löschung begonnen hat, liefert keine
-- Zeile: Er meldet sich nicht mehr an.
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
select id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id
from accounts
where id = @id;

-- name: GetMailRecipient :one
-- An wen eine E-Mail an den Account ginge. Ein Account, der gelöscht wird, bekommt keine mehr.
select id, email, locale, keycloak_id
from accounts
where id = @id
  and deleted_at is null;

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
select exists (select 1 from accounts where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8") and deleted_at is null);

-- name: LockAccount :one
-- Reiht hintereinander, was die Zahl der Spaces eines Accounts ändert (anlegen, beitreten, wiederherstellen), und
-- das Löschen des Accounts dahinter. Ein Account, dessen Löschung begonnen hat, liefert keine Zeile: Eine Anfrage,
-- die vorher an der Anmeldung vorbeikam und auf die Sperre wartete, macht ihn nirgends mehr zum Mitglied.
select id, email, name, locale
from accounts
where id = @id
  and deleted_at is null
for update;

-- name: GetLocaleByEmail :one
-- Die Sprache, in der jemand E-Mails lesen will, soweit ein Account mit dieser Adresse es festlegt.
select locale
from accounts
where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and deleted_at is null
order by id
limit 1;

-- name: MarkAccountDeleted :one
-- Beginnt die Löschung (Spezifikation 3.1): Ab jetzt meldet sich der Account nicht mehr an und zählt nirgends
-- mehr als Owner. Den Rest erledigt der Job account_delete.
update accounts
set deleted_at = now(),
    version    = version + 1,
    updated_at = now()
where id = @id
  and deleted_at is null
returning keycloak_id;

-- name: GetAccountBeingDeleted :one
-- Der Account, dessen Löschung begonnen hat; keine Zeile, wenn es ihn nicht mehr gibt.
select keycloak_id, deleted_at
from accounts
where id = @id;

-- name: ListAccountsNotBeingDeleted :many
-- Welche dieser Accounts es gibt, ohne dass ihre Löschung begonnen hat. Für Accounts, deren Löschung der
-- Objektspeicher kennt, heißt das: Die Datenbank ist auf einen Zeitpunkt davor neu aufgebaut (Spezifikation 7.4).
select id
from accounts
where id = any (@ids::uuid[])
  and deleted_at is null
order by id;

-- name: DeleteAccount :one
select nacho_delete_account(@id);
