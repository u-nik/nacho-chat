-- name: CreateGroup :one
insert into user_groups (space_id, id, handle, name, description, created_by)
values (@space_id, @id, @handle, @name, @description, @created_by)
returning *;

-- name: CountGroups :one
select count(*)
from user_groups
where space_id = @space_id;

-- name: GetGroup :one
-- A group with the number of its active members: a deactivated member stays in it and counts for nothing.
-- belongs says whether member_id is in it: a message that mentions the group mentions them.
select sqlc.embed(g),
       (select count(*)
        from user_group_members gm
        join memberships m on m.space_id = gm.space_id and m.id = gm.member_id and m.status = 'active'
        where gm.space_id = g.space_id and gm.group_id = g.id)::integer as member_count,
       exists (select 1 from user_group_members gm
               where gm.space_id = g.space_id and gm.group_id = g.id and gm.member_id = @member_id) as belongs
from user_groups g
where g.space_id = @space_id
  and g.id = @id;

-- name: LockGroup :one
select *
from user_groups
where space_id = @space_id
  and id = @id
for update;

-- name: ListGroups :many
-- The groups of the Space by handle, in the order of names (5.6); after_handle and after_id are the last entry
-- of the previous page. belongs as in GetGroup.
select sqlc.embed(g),
       (select count(*)
        from user_group_members gm
        join memberships m on m.space_id = gm.space_id and m.id = gm.member_id and m.status = 'active'
        where gm.space_id = g.space_id and gm.group_id = g.id)::integer as member_count,
       exists (select 1 from user_group_members gm
               where gm.space_id = g.space_id and gm.group_id = g.id and gm.member_id = @member_id) as belongs
from user_groups g
where g.space_id = @space_id
  and (g.handle collate name_order, g.id) > (@after_handle::text, @after_id::uuid)
order by g.handle collate name_order, g.id
limit @max_rows;

-- name: UpdateGroup :one
-- The version is part of the condition: a change based on an outdated state changes nothing.
update user_groups
set handle      = @handle,
    name        = @name,
    description = @description,
    version     = version + 1,
    updated_at  = now()
where space_id = @space_id
  and id = @id
  and version = @version
returning *;

-- name: DeleteGroup :execrows
delete from user_groups
where space_id = @space_id
  and id = @id;

-- name: CountGroupMembers :one
-- All rows, deactivated members included: the limit counts who is in the group.
select count(*)
from user_group_members
where space_id = @space_id
  and group_id = @group_id;

-- name: AddGroupMember :execrows
insert into user_group_members (space_id, group_id, member_id)
values (@space_id, @group_id, @member_id)
on conflict do nothing;

-- name: GetGroupMember :one
select gm.added_at
from user_group_members gm
where gm.space_id = @space_id
  and gm.group_id = @group_id
  and gm.member_id = @member_id;

-- name: RemoveGroupMember :execrows
delete from user_group_members
where space_id = @space_id
  and group_id = @group_id
  and member_id = @member_id;

-- name: ListGroupMembers :many
-- The members of a group by the name they appear under, with their role in the Space, their kind and the
-- picture they show there: a bot has only the one of its membership.
select m.id, m.status, m.role, m.role_id, sr.name as role_name, m.kind, gm.added_at, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from user_group_members gm
join memberships m on m.space_id = gm.space_id and m.id = gm.member_id
left join accounts a on a.id = m.account_id
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where gm.space_id = @space_id
  and gm.group_id = @group_id
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: RemoveMemberFromGroups :execrows
-- Whoever leaves the Space or is removed leaves all its groups.
delete from user_group_members
where space_id = @space_id
  and member_id = @member_id;

-- name: ListGroupRefs :many
-- Handles for group IDs, for the mentions of a page of messages; a group that does not exist is missing.
select id, handle
from user_groups
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListMentionedGroups :many
-- The groups a text mentions that exist, with the number of their active members: above a limit, mentioning one
-- in a channel needs the permission for @channel.
select g.id,
       (select count(*)
        from user_group_members gm
        join memberships m on m.space_id = gm.space_id and m.id = gm.member_id and m.status = 'active'
        where gm.space_id = g.space_id and gm.group_id = g.id)::integer as member_count
from user_groups g
where g.space_id = @space_id
  and g.id = any (@ids::uuid[]);

-- name: AddGroupMentions :exec
-- One row per member of each group who is active and belongs to the conversation, as of now: later changes to
-- the group do not rewrite whom the message mentioned. A member of two of the groups gets a row for each.
insert into mentions (space_id, message_id, conversation_id, thread_root_id, seq, author_id, member_id, group_id)
select @space_id, @message_id, @conversation_id, @thread_root_id, @seq, @author_id, gm.member_id, gm.group_id
from user_group_members gm
join memberships m on m.space_id = gm.space_id and m.id = gm.member_id and m.status = 'active'
join conversation_members cm
  on cm.space_id = gm.space_id and cm.conversation_id = @conversation_id and cm.member_id = gm.member_id
where gm.space_id = @space_id
  and gm.group_id = any (@group_ids::uuid[]);

-- name: DeleteMentionsOfMessageExceptGroups :exec
-- What an edit replaces: the mentions by name and of everyone, and those of groups the text no longer mentions.
-- The rows of a group the text still mentions stay as they were when it first did.
delete from mentions
where space_id = @space_id
  and message_id = @message_id
  and (group_id is null or not group_id = any (coalesce(@kept_group_ids::uuid[], '{}')));

-- name: AddGroupToConversation :many
-- The active members of the group who do not belong to the channel yet; they start with the current state as
-- read. In a fixed order, like every insert of several members.
insert into conversation_members (space_id, conversation_id, member_id, last_read_seq, joined_at)
select gm.space_id, @conversation_id, gm.member_id, @last_read_seq, clock_timestamp()
from user_group_members gm
join memberships m on m.space_id = gm.space_id and m.id = gm.member_id and m.status = 'active'
where gm.space_id = @space_id
  and gm.group_id = @group_id
order by gm.member_id
on conflict do nothing
returning member_id;
