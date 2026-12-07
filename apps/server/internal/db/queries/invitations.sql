-- name: UpsertEmailInvitation :one
-- Je Space und Adresse gibt es eine offene Einladung; wer erneut einlädt, erneuert Token und Frist.
insert into invitations (space_id, id, kind, email, token_hash, created_by, invited_by_name, expires_at, max_uses)
values (@space_id, @id, 'email', @email, @token_hash, @created_by, @invited_by_name, @expires_at, 1)
on conflict (space_id, lower(email)) where kind = 'email' and revoked_at is null and uses = 0
    do update set token_hash      = excluded.token_hash,
                  created_by      = excluded.created_by,
                  invited_by_name = excluded.invited_by_name,
                  expires_at      = excluded.expires_at
returning *;

-- name: RemoveClosedInvitations :one
select nacho_remove_closed_invitations(@closed_before, @max_rows);

-- name: CreateLinkInvitation :one
insert into invitations (space_id, id, kind, token_hash, created_by, invited_by_name, expires_at, max_uses)
values (@space_id, @id, 'link', @token_hash, @created_by, @invited_by_name, @expires_at, sqlc.narg('max_uses'))
returning *;

-- name: GetOpenInvitation :one
select *
from invitations
where space_id = @space_id
  and id = @id
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses);

-- name: GetInvitationForDelivery :one
-- Was worker für die E-Mail braucht; eine inzwischen zurückgezogene oder angenommene Einladung liefert nichts.
select i.email, i.token_hash, i.invited_by_name, i.expires_at, s.name as space_name
from invitations i
join spaces s on s.id = i.space_id
where i.space_id = @space_id
  and i.id = @id
  and i.kind = 'email'
  and i.revoked_at is null
  and i.uses = 0
  and i.expires_at > now()
  and s.deleted_at is null;

-- name: GetInvitationByTokenHash :one
-- Ohne Sperre: Solange die Transaktion nicht im Space der Einladung steht, lässt Row-Level Security sie
-- zwar lesen, aber nicht sperren. Der Zustand zählt erst nach LockInvitation.
select *
from invitations
where token_hash = @token_hash;

-- name: GetInvitationForEmail :one
select space_id, id
from invitations
where id = @id
  and kind = 'email'
  and lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8");

-- name: LockInvitation :one
select *
from invitations
where space_id = @space_id
  and id = @id
for update;

-- name: ListOpenInvitations :many
-- Die neueste zuerst; before_created_at und before_id sind der letzte Eintrag der vorigen Seite.
select *
from invitations
where space_id = @space_id
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses)
  and (created_at, id) < (@before_created_at::timestamptz, @before_id::uuid)
order by created_at desc, id desc
limit @max_rows;

-- name: ListInvitationsForEmail :many
-- Offene Einladungen an die Adresse eines Accounts über alle Spaces, die zuerst ablaufende zuerst. Spaces, in
-- denen der Account schon Mitglied ist, fehlen: Dort gibt es nichts mehr anzunehmen.
select i.id, i.invited_by_name, i.expires_at, s.name as space_name, s.icon as space_icon
from invitations i
join spaces s on s.id = i.space_id
where i.kind = 'email'
  and lower(i.email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and i.revoked_at is null
  and i.uses = 0
  and i.expires_at > now()
  and s.deleted_at is null
  and not exists (select 1 from memberships m
                  where m.space_id = i.space_id and m.account_id = @account_id and m.status = 'active')
  and (i.expires_at, i.id) > (@after_expires_at::timestamptz, @after_id::uuid)
order by i.expires_at, i.id
limit @max_rows;

-- name: RevokeInvitation :execrows
update invitations
set revoked_at = now()
where space_id = @space_id
  and id = @id
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses);

-- name: RenewEmailInvitation :one
update invitations
set token_hash      = @token_hash,
    expires_at      = @expires_at,
    created_by      = @created_by,
    invited_by_name = @invited_by_name
where space_id = @space_id
  and id = @id
  and kind = 'email'
  and revoked_at is null
  and uses = 0
returning *;

-- name: CountInvitationUse :exec
update invitations
set uses = uses + 1
where space_id = @space_id
  and id = @id;

-- name: InvitationIsFor :one
-- Ob eine Einladung per E-Mail an diese Adresse geht. Groß- und Kleinschreibung vergleicht überall die
-- Datenbank, damit es genau eine Auslegung gibt.
select exists (select 1
               from invitations
               where space_id = @space_id
                 and id = @id
                 and kind = 'email'
                 and lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8"));

-- name: ForgetInviterName :exec
-- Wer eingeladen hat, hat seinen Account gelöscht: Die Einladung nennt ihn nicht mehr.
update invitations
set invited_by_name = ''
where space_id = @space_id
  and created_by = @created_by
  and invited_by_name <> '';
