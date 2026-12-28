-- name: ListSpaceRoles :many
-- The roles a Space made for itself, by name, each with how many people have it, deactivated ones included: whom it
-- affects when the role goes or changes.
select sqlc.embed(r),
       (select count(*)
        from memberships m
        where m.space_id = r.space_id and m.role_id = r.id and m.role = 'member' and m.status <> 'removed')::integer as member_count
from space_roles r
where r.space_id = @space_id
order by lower(r.name collate name_order), r.id;

-- name: GetSpaceRole :one
select sqlc.embed(r),
       (select count(*)
        from memberships m
        where m.space_id = r.space_id and m.role_id = r.id and m.role = 'member' and m.status <> 'removed')::integer as member_count
from space_roles r
where r.space_id = @space_id
  and r.id = @id;

-- name: CountBuiltInRoles :many
-- How many people have each of the built-in roles, counted as in ListSpaceRoles: a bot, a stand-in and somebody of another
-- Space are nobody to give a role to.
select role, count(*)::integer as member_count
from memberships
where space_id = @space_id
  and status <> 'removed'
  and kind = 'person'
  and (role <> 'member' or role_id is null)
group by role;

-- name: LockSpaceRole :one
select *
from space_roles
where space_id = @space_id
  and id = @id
for update;

-- name: CountSpaceRoles :one
select count(*)
from space_roles
where space_id = @space_id;

-- name: CreateSpaceRole :one
insert into space_roles (space_id, id, name, description, permissions)
values (@space_id, @id, @name, @description, @permissions::text[])
returning *;

-- name: UpdateSpaceRole :one
-- The version is part of the condition: a change based on an outdated state changes nothing.
update space_roles
set name        = @name,
    description = @description,
    permissions = @permissions::text[],
    version     = version + 1,
    updated_at  = now()
where space_id = @space_id
  and id = @id
  and version = @version
returning *;

-- name: TakeSpaceRole :execrows
-- Whoever has the role is a plain member again, before it goes (DeleteSpaceRole).
update memberships holder
set role_id    = null,
    updated_at = now()
where holder.space_id = @space_id
  and holder.id in (select m.id
                    from memberships m
                    where m.space_id = @space_id
                      and m.role_id = @role_id::uuid
                    order by m.id
                    for no key update);

-- name: DeleteSpaceRole :execrows
delete from space_roles
where space_id = @space_id
  and id = @id;
