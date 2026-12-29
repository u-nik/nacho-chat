-- name: ListChannelGroupsOfMember :many
-- The member's channel groups in their order.
select *
from channel_groups
where space_id = @space_id
  and member_id = @member_id
order by position, id;

-- name: GetChannelGroup :one
-- One of the member's own: the groups of others are as good as not there.
select *
from channel_groups
where space_id = @space_id
  and id = @id
  and member_id = @member_id;

-- name: ListChannelGroupEntriesOfMember :many
-- The conversations in the member's groups, each group's in their order. Whoever left a channel has no entry for it
-- any more; a deleted conversation keeps its entries until its purge takes them along, and is left out until then.
select e.group_id, e.conversation_id
from channel_group_entries e
join conversations c on c.space_id = e.space_id and c.id = e.conversation_id
where e.space_id = @space_id
  and e.member_id = @member_id
  and c.deleted_at is null
order by e.group_id, e.position, e.conversation_id;

-- name: ListChannelGroupEntries :many
-- The conversations in one of the member's groups in their order, as ListChannelGroupEntriesOfMember shows them.
select e.conversation_id
from channel_group_entries e
join conversations c on c.space_id = e.space_id and c.id = e.conversation_id
where e.space_id = @space_id
  and e.member_id = @member_id
  and e.group_id = @group_id
  and c.deleted_at is null
order by e.position, e.conversation_id;

-- name: GetChannelGroupEntry :one
-- The group the conversation is in for the member, if any.
select group_id
from channel_group_entries
where space_id = @space_id
  and member_id = @member_id
  and conversation_id = @conversation_id;

-- name: CreateChannelGroup :one
insert into channel_groups (space_id, id, member_id, name, position)
values (@space_id, @id, @member_id, @name, @position)
returning *;

-- name: UpdateChannelGroup :exec
update channel_groups
set name      = @name,
    collapsed = @collapsed
where space_id = @space_id
  and id = @id
  and member_id = @member_id;

-- name: OrderChannelGroups :exec
-- Numbers the member's groups in the order of @ids from 0.
update channel_groups g
set position = placed.ordinality - 1
from unnest(@ids::uuid[]) with ordinality as placed (id, ordinality)
where g.space_id = @space_id
  and g.member_id = @member_id
  and g.id = placed.id;

-- name: DeleteChannelGroup :execrows
-- Its entries go with it: the conversations are in no group then.
delete from channel_groups
where space_id = @space_id
  and id = @id
  and member_id = @member_id;

-- name: DeleteChannelGroupsOfMember :exec
-- The member leaves the Space: the groups go with the membership, their entries with them.
delete from channel_groups
where space_id = @space_id
  and member_id = @member_id;

-- name: PutChannelGroupEntry :exec
-- Into the group, out of any other group of the member: a conversation is in one at most.
insert into channel_group_entries (space_id, member_id, conversation_id, group_id, position)
values (@space_id, @member_id, @conversation_id, @group_id, @position)
on conflict (space_id, member_id, conversation_id) do update
set group_id = excluded.group_id,
    position = excluded.position;

-- name: OrderChannelGroupEntries :exec
-- Numbers the entries of one of the member's groups in the order of @conversation_ids from 0.
update channel_group_entries e
set position = placed.ordinality - 1
from unnest(@conversation_ids::uuid[]) with ordinality as placed (conversation_id, ordinality)
where e.space_id = @space_id
  and e.member_id = @member_id
  and e.group_id = @group_id
  and e.conversation_id = placed.conversation_id;

-- name: DeleteChannelGroupEntry :execrows
delete from channel_group_entries
where space_id = @space_id
  and member_id = @member_id
  and group_id = @group_id
  and conversation_id = @conversation_id;

-- name: ListSidebarSectionsOfMember :many
-- Whether the member's sidebar shows "Favorites", "Channels" and "Direct messages" collapsed; a section without a row is
-- expanded.
select section, collapsed
from sidebar_sections
where space_id = @space_id
  and member_id = @member_id
order by section;

-- name: PutSidebarSection :exec
insert into sidebar_sections (space_id, member_id, section, collapsed)
values (@space_id, @member_id, @section, @collapsed)
on conflict (space_id, member_id, section) do update
set collapsed = excluded.collapsed;

-- name: DeleteSidebarSectionsOfMember :exec
-- The member leaves the Space: the state of the sections goes with the membership, like the groups.
delete from sidebar_sections
where space_id = @space_id
  and member_id = @member_id;
