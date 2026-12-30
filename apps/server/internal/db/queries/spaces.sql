-- name: CreateSpace :one
insert into spaces (id, slug, name, icon, created_by, search_language)
values (@id, @slug, @name, @icon, @created_by, @search_language)
returning *;

-- name: GetSpace :one
select *
from spaces
where id = @id;

-- name: HoldSpace :one
-- Holds a Space shared and reads it as it is now, for a job that decides by whether the Space is deleted after it
-- waited its turn: deleting and restoring it (LockSpace) wait for the job, and the job for them.
select *
from spaces
where id = @id
for share;

-- name: LockSpace :one
-- Serializes everything that changes members, roles and invitations of a Space. The lock allows rows that
-- refer to the Space: whoever only creates something in the Space does not wait for it.
select *
from spaces
where id = @id
for no key update;

-- name: ListSpacesOfAccount :many
-- A deleted Space only appears for its Owners; a suspended one for everybody, who sees that it is unavailable. First
-- the live ones, then the deleted ones, each by name;
-- after_deleted, after_name and after_id are the last entry of the previous page. The limit of 50 memberships
-- keeps the list small, but not strictly: deleted Spaces do not count, and others can reactivate the account
-- in further ones.
select sqlc.embed(s), m.id as member_id, m.role as member_role, m.role_id, sr.name as role_name, sr.permissions as role_permissions,
       m.away as member_away, m.colors as member_colors,
       lower(s.name collate name_order)::text as sort_name
from memberships m
join spaces s on s.id = m.space_id
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.account_id = @account_id
  and m.status = 'active'
  and (s.deleted_at is null or m.role = 'owner')
  and ((s.deleted_at is not null), lower(s.name collate name_order), s.id) > (@after_deleted::boolean, @after_name::text, @after_id::uuid)
order by (s.deleted_at is not null), lower(s.name collate name_order), s.id
limit @max_rows;

-- name: CountOwnActiveMemberships :one
-- In how many Spaces the account of the transaction is an active member. Deleted Spaces do not count: for
-- their members they are gone, and they can no longer be left. Suspended ones do, which cannot be left either: they are
-- in the list of their members and open again without asking anybody.
select count(*)::integer
from memberships m
join spaces s on s.id = m.space_id
where m.account_id = nacho_account()
  and m.status = 'active'
  and s.deleted_at is null;

-- name: OwnSpacesCreatedSince :one
select nacho_spaces_created_since(@since);

-- name: UpdateSpace :one
-- Returns no row if version is no longer the state that was read.
update spaces
set name                        = coalesce(sqlc.narg('name'), name),
    icon                        = coalesce(sqlc.narg('icon'), icon),
    members_may_invite          = coalesce(sqlc.narg('members_may_invite'), members_may_invite),
    members_may_create_channels = coalesce(sqlc.narg('members_may_create_channels'), members_may_create_channels),
    members_may_mention_channel = coalesce(sqlc.narg('members_may_mention_channel'), members_may_mention_channel),
    guests_may_mention_channel  = coalesce(sqlc.narg('guests_may_mention_channel'), guests_may_mention_channel),
    members_may_manage_bots     = coalesce(sqlc.narg('members_may_manage_bots'), members_may_manage_bots),
    members_may_manage_groups   = coalesce(sqlc.narg('members_may_manage_groups'), members_may_manage_groups),
    members_may_add_emoji       = coalesce(sqlc.narg('members_may_add_emoji'), members_may_add_emoji),
    members_may_connect_apps    = coalesce(sqlc.narg('members_may_connect_apps'), members_may_connect_apps),
    invitation_links_enabled    = coalesce(sqlc.narg('invitation_links_enabled'), invitation_links_enabled),
    link_previews               = coalesce(sqlc.narg('link_previews'), link_previews),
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
-- Only within the grace period: after that the Space belongs to the job that removes it for good. now() is the start of
-- the transaction, which may lie before the end of the grace period although the removal has begun since.
update spaces
set deleted_at = null,
    purge_at   = null,
    version    = version + 1,
    updated_at = now()
where id = @id
  and deleted_at is not null
  and purge_at > now()
  and purge_started_at is null;

-- name: SpacesDueForPurge :many
select nacho_spaces_due_for_purge(@after_id::uuid, @max_rows::integer)::uuid as id;

-- name: SpacePurgeDelay :one
select nacho_space_purge_delay();

-- name: MarkSpacePurgeStarted :execrows
-- Nothing of a Space goes before this is committed: from then on nobody restores it. No row if an Owner did so first.
update spaces
set purge_started_at = now(),
    version          = version + 1,
    updated_at       = now()
where id = @id
  and purge_at <= now()
  and purge_started_at is null;

-- name: PurgeSpace :execrows
-- The grace period is checked here once more: between selection and deletion an Owner may have restored the
-- Space.
delete from spaces
where id = @id
  and purge_at <= now();

-- name: SetSpaceSuspension :one
-- Suspends a Space, or changes why it is suspended: since when stays as it was.
update spaces
set suspended_at      = coalesce(suspended_at, @suspended_at::timestamptz),
    suspension_reason = @reason::text,
    version           = version + 1,
    updated_at        = now()
where id = @id
returning *;

-- name: ClearSpaceSuspension :one
update spaces
set suspended_at      = null,
    suspension_reason = null,
    version           = version + 1,
    updated_at        = now()
where id = @id
returning *;
