-- name: CreateSpace :one
insert into spaces (id, slug, name, icon, created_by, search_language)
values (@id, @slug, @name, @icon, @created_by, @search_language)
returning *;

-- name: GetSpace :one
select *
from spaces
where id = @id;

-- name: LockSpace :one
-- Reiht alles hintereinander, was Mitglieder, Rollen und Einladungen eines Space ändert. Die Sperre lässt
-- Zeilen zu, die auf den Space verweisen: Wer nur etwas im Space anlegt, wartet nicht auf sie.
select *
from spaces
where id = @id
for no key update;

-- name: ListSpacesOfAccount :many
-- Ein gelöschter Space erscheint nur noch bei seinen Ownern. Erst die lebenden, dann die gelöschten, jeweils
-- nach Namen; after_deleted, after_name und after_id sind der letzte Eintrag der vorigen Seite. Die Grenze von
-- 50 Mitgliedschaften hält die Liste klein, aber nicht streng: Gelöschte Spaces zählen nicht mit, und andere
-- können den Account in weiteren reaktivieren.
select sqlc.embed(s), m.id as member_id, m.role as member_role, m.away as member_away, lower(s.name collate name_order)::text as sort_name
from memberships m
join spaces s on s.id = m.space_id
where m.account_id = @account_id
  and m.status = 'active'
  and (s.deleted_at is null or m.role = 'owner')
  and ((s.deleted_at is not null), lower(s.name collate name_order), s.id) > (@after_deleted::boolean, @after_name::text, @after_id::uuid)
order by (s.deleted_at is not null), lower(s.name collate name_order), s.id
limit @max_rows;

-- name: CountOwnActiveMemberships :one
-- In wie vielen Spaces der Account der Transaktion aktives Mitglied ist. Gelöschte Spaces zählen nicht: Für
-- ihre Mitglieder sind sie weg, und verlassen lassen sie sich nicht mehr.
select count(*)::integer
from memberships m
join spaces s on s.id = m.space_id
where m.account_id = nacho_account()
  and m.status = 'active'
  and s.deleted_at is null;

-- name: OwnSpacesCreatedSince :one
select nacho_spaces_created_since(@since);

-- name: UpdateSpace :one
-- Liefert keine Zeile, wenn version nicht mehr der gelesene Stand ist.
update spaces
set name                        = coalesce(sqlc.narg('name'), name),
    icon                        = coalesce(sqlc.narg('icon'), icon),
    members_may_invite          = coalesce(sqlc.narg('members_may_invite'), members_may_invite),
    members_may_create_channels = coalesce(sqlc.narg('members_may_create_channels'), members_may_create_channels),
    members_may_mention_channel = coalesce(sqlc.narg('members_may_mention_channel'), members_may_mention_channel),
    invitation_links_enabled    = coalesce(sqlc.narg('invitation_links_enabled'), invitation_links_enabled),
    search_language             = coalesce(sqlc.narg('search_language'), search_language),
    version                     = version + 1,
    updated_at                  = now()
where id = @id
  and version = @version
returning *;

-- name: MarkSpaceDeleted :one
update spaces
set deleted_at = @deleted_at,
    purge_at   = @purge_at,
    version    = version + 1,
    updated_at = now()
where id = @id
  and deleted_at is null
returning *;

-- name: RestoreSpace :execrows
-- Nur innerhalb der Frist: Danach gehört der Space dem Job, der ihn endgültig entfernt.
update spaces
set deleted_at = null,
    purge_at   = null,
    version    = version + 1,
    updated_at = now()
where id = @id
  and deleted_at is not null
  and purge_at > now();

-- name: SpacesDueForPurge :many
select nacho_spaces_due_for_purge(@max_rows)::uuid as id;

-- name: PurgeSpace :execrows
-- Die Frist wird hier noch einmal geprüft: Zwischen Auswahl und Löschen kann ein Owner wiederhergestellt haben.
delete from spaces
where id = @id
  and purge_at <= now();
