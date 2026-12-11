-- name: GetActiveMembership :one
select id, role, away, colors
from memberships
where space_id = @space_id
  and account_id = @account_id
  and status = 'active';

-- name: GetActiveBotMembership :one
-- A bot acting through its token, which names the bot by its member ID.
select id, role, away
from memberships
where space_id = @space_id
  and id = @id
  and kind = 'bot'
  and status = 'active';

-- name: GetMembershipOfAccount :one
-- Locked like LockMember: rows that refer to the member do not wait for it.
select id, role, status, away, colors
from memberships
where space_id = @space_id
  and account_id = @account_id
for no key update;

-- name: CreateMembership :exec
insert into memberships (space_id, id, account_id, role, status)
values (@space_id, @id, @account_id, @role, 'active');

-- name: GetMember :one
select m.id, m.account_id, m.role, m.status, m.display_name, m.created_at,
       coalesce(a.name, '') as account_name, coalesce(a.email, '') as account_email, m.kind,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id, (m.avatar_id is not null)::boolean as space_avatar
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = @id;

-- name: LockMember :one
-- The lock allows rows that refer to the member: whoever is writing right now does not wait for it.
-- The ID of a member never changes, and the row is only deleted with the Space.
select id, account_id, role, status, display_name, avatar_id, kind
from memberships
where space_id = @space_id
  and id = @id
for no key update;

-- name: ListMembers :many
-- By the name the member appears under; after_name and after_id are the last entry of the previous page.
-- The search folds search text and names with the same function and a fixed collation. With the collation of
-- the database ("C" with CloudNativePG) an upper-case umlaut would stay upper-case, and whoever types it in
-- lower case would search in vain.
-- The search text is written as sqlc.arg there: with @search before "collate", sqlc generates a broken query.
-- status, if not empty, only lets through members with this status; outside, if set, only those who do not
-- belong to this conversation.
select m.id, m.account_id, m.role, m.status, m.display_name, m.created_at,
       coalesce(a.name, '') as account_name, coalesce(a.email, '') as account_email, m.kind,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id, (m.avatar_id is not null)::boolean as space_avatar,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.status in ('active', 'deactivated')
  and (@status::text = '' or m.status = @status::text)
  and (sqlc.narg(outside)::uuid is null
       or not exists (select 1 from conversation_members cm
                      where cm.space_id = m.space_id and cm.conversation_id = sqlc.narg(outside)::uuid and cm.member_id = m.id))
  and (@search::text = ''
       or position(lower(sqlc.arg(search)::text collate "pg_c_utf8") in lower(coalesce(nullif(m.display_name, ''), a.name, '') collate "pg_c_utf8")) > 0)
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: ListOwnMemberships :many
-- Who the account of the transaction is in its Spaces: active memberships in Spaces that still exist.
-- realtime reads from it the name next to "is typing" and whether the member has set themselves away (5.8).
select m.space_id, m.id, m.away, coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from memberships m
join spaces s on s.id = m.space_id and s.deleted_at is null
join accounts a on a.id = m.account_id
where m.account_id = nacho_account()
  and m.status = 'active'
order by m.space_id
limit @max_rows;

-- name: ListInvitingMembers :many
-- The active members who may see the invitations of a Space and invite: owners and admins, and members where the
-- Space lets them (authz.Invite).
select id
from memberships
where space_id = @space_id
  and status = 'active'
  and (role in ('owner', 'admin') or (role = 'member' and @members_may_invite::boolean))
order by id
limit @max_rows;

-- name: ListActiveMemberAccounts :many
-- A page of the active members of a Space with their account, by member; after_id is the last one of the previous
-- page. An account whose deletion has begun is left out.
select m.id, a.id as account_id
from memberships m
join accounts a on a.id = m.account_id and a.deleted_at is null
where m.space_id = @space_id
  and m.status = 'active'
  and m.id > @after_id
order by m.id
limit @max_rows;

-- name: SetMemberAway :execrows
update memberships
set away = @away
where space_id = @space_id
  and id = @id
  and away <> @away;

-- name: SetMemberColors :execrows
-- The member's colors of their own in the Space, as the share code writes them; null takes them away.
update memberships
set colors = sqlc.narg('colors')
where space_id = @space_id
  and id = @id
  and colors is distinct from sqlc.narg('colors');

-- name: CountActiveOwners :one
-- An Owner whose account is being deleted no longer counts: they will be gone in a few moments.
select count(*)
from memberships m
where m.space_id = @space_id
  and m.role = 'owner'
  and m.status = 'active'
  and not exists (select 1 from accounts a where a.id = m.account_id and a.deleted_at is not null);

-- name: UpdateMembership :exec
update memberships
set role         = @role,
    status       = @status,
    display_name = @display_name,
    updated_at   = now()
where space_id = @space_id
  and id = @id;

-- name: ListOwnerAccounts :many
-- The Owners of a Space with their address: whatever must be noticed among equal Owners goes to them.
-- spaces.maxNoticeRecipients also knows the upper limit; whoever reaches it shows up in the log.
select a.id, a.email, a.name, a.locale
from memberships m
join accounts a on a.id = m.account_id and a.deleted_at is null
where m.space_id = @space_id
  and m.role = 'owner'
  and m.status = 'active'
order by a.id
limit 100;

-- name: ListOwnOwnedSpaces :many
-- The Spaces that still exist and whose active Owner is the account of the transaction: whoever deletes an
-- account may not leave any of them without an Owner (specification 3.1).
select s.id, s.slug, s.name
from memberships m
join spaces s on s.id = m.space_id and s.deleted_at is null
where m.account_id = nacho_account()
  and m.role = 'owner'
  and m.status = 'active'
order by lower(s.name collate name_order), s.id;

-- name: ListAllOwnMemberships :many
-- Every membership of the account of the transaction, in any state and also in deleted Spaces: what the
-- deletion of the account has to take care of in every Space.
select space_id, id, status
from memberships
where account_id = nacho_account()
order by space_id, id;

-- name: AnonymizeMembership :exec
-- The account is deleted. The row stays so that what the member wrote keeps an author, but without a link to
-- the account and without a name: the author shows as "Deleted user".
update memberships
set account_id   = null,
    role         = 'member',
    status       = 'removed',
    display_name = '',
    away         = false,
    colors       = null,
    updated_at   = now()
where space_id = @space_id
  and id = @id;
