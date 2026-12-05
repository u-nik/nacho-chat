-- name: CreateSpace :one
insert into spaces (id, slug, name, icon, created_by)
values (@id, @slug, @name, @icon, @created_by)
returning *;

-- name: GetSpace :one
select *
from spaces
where id = @id;

-- name: LockSpace :one
-- Reiht alles hintereinander, was Rollen und Mitgliedschaften eines Space ändert.
select id
from spaces
where id = @id
for update;

-- name: ListSpacesOfAccount :many
-- Ein gelöschter Space erscheint nur noch bei seinen Ownern.
select sqlc.embed(s), m.id as member_id, m.role as member_role
from memberships m
join spaces s on s.id = m.space_id
where m.account_id = @account_id
  and m.status = 'active'
  and (s.deleted_at is null or m.role = 'owner')
order by lower(s.name), s.id;

-- name: CountActiveMemberships :one
select nacho_active_memberships(@account_id);

-- name: SpacesCreatedSince :one
select nacho_spaces_created_since(@account_id, @since);

-- name: UpdateSpace :one
-- Liefert keine Zeile, wenn version nicht mehr der gelesene Stand ist.
update spaces
set name                        = coalesce(sqlc.narg('name'), name),
    icon                        = coalesce(sqlc.narg('icon'), icon),
    members_may_invite          = coalesce(sqlc.narg('members_may_invite'), members_may_invite),
    members_may_create_channels = coalesce(sqlc.narg('members_may_create_channels'), members_may_create_channels),
    members_may_mention_channel = coalesce(sqlc.narg('members_may_mention_channel'), members_may_mention_channel),
    invitation_links_enabled    = coalesce(sqlc.narg('invitation_links_enabled'), invitation_links_enabled),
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
