-- name: GetActiveMembership :one
-- With the role of the Space the member has, if any (authz.Stored).
select m.id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions, m.away, m.colors
from memberships m
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.account_id = @account_id
  and m.status = 'active';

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
select m.id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions, m.status, m.away, m.colors
from memberships m
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.account_id = @account_id
for no key update of m;

-- name: CreateMembership :exec
insert into memberships (space_id, id, account_id, role, status, guest_until)
values (@space_id, @id, @account_id, @role, 'active', sqlc.narg('guest_until'));

-- name: GetMember :one
-- An account whose deletion has begun shows no address, title or phone number any more, also while the job has yet to
-- take it out of the Space (specification 3.3), and its name only where the member has no other. Its time zone is empty
-- for everybody, the member themselves included, unless the account lets others see its local time (specification 3.1).
select m.id, m.account_id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions,
       m.status, m.display_name, m.created_at, m.guest_until,
       (case when a.deleted_at is null or m.display_name = '' then coalesce(a.name, '') else '' end)::text as account_name,
       coalesce(case when a.deleted_at is null then a.email end, '')::text as account_email, m.kind,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id, (m.avatar_id is not null)::boolean as space_avatar,
       m.external_space,
       (case when a.deleted_at is null then m.title else '' end)::text as title,
       (case when a.deleted_at is null then m.phone else '' end)::text as phone,
       (case when a.deleted_at is null and a.show_local_time then a.time_zone else '' end)::text as time_zone,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated
from memberships m
left join accounts a on a.id = m.account_id
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
where m.space_id = @space_id
  and m.id = @id;

-- name: LockMember :one
-- The lock allows rows that refer to the member: whoever is writing right now does not wait for it.
-- The ID of a member never changes, and the row is only deleted with the Space.
select m.id, m.account_id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions,
       m.status, m.display_name, m.guest_until, m.avatar_id, m.kind,
       (m.custom_status_emoji <> '')::boolean as has_custom_status
from memberships m
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.id = @id
for no key update of m;

-- name: ListMembers :many
-- By the name the member appears under; after_name and after_id are the last entry of the previous page.
-- The search folds search text and names with the same function and a fixed collation. With the collation of
-- the database ("C" with CloudNativePG) an upper-case umlaut would stay upper-case, and whoever types it in
-- lower case would search in vain.
-- The search text is written as sqlc.arg there: with @search before "collate", sqlc generates a broken query.
-- status, if not empty, only lets through members with this status, role only those with this role, role_id, if set, only
-- those with this role of the Space; bots, if set, only the bots or only everybody else;
-- outside, if set, only those who do not belong to this conversation, inside only those who do. guest, if set, is a
-- guest who asks: they see only themselves and whoever shares a conversation with them (specification 3.3). Account
-- name, address, title, phone number and time zone as in GetMember. An external member stands for somebody of another
-- space in what the two share (specification 3.27): whoever reads (viewer) sees them only where they see a conversation
-- the external member belongs to, a public channel or one of their own. An external member has no account and so no
-- address.
select m.id, m.account_id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions,
       m.status, m.display_name, m.created_at, m.guest_until,
       (case when a.deleted_at is null or m.display_name = '' then coalesce(a.name, '') else '' end)::text as account_name,
       coalesce(case when a.deleted_at is null then a.email end, '')::text as account_email, m.kind,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id, (m.avatar_id is not null)::boolean as space_avatar,
       m.external_space,
       (case when a.deleted_at is null then m.title else '' end)::text as title,
       (case when a.deleted_at is null then m.phone else '' end)::text as phone,
       (case when a.deleted_at is null and a.show_local_time then a.time_zone else '' end)::text as time_zone,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from memberships m
left join accounts a on a.id = m.account_id
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
where m.space_id = @space_id
  and m.status in ('active', 'deactivated')
  and (m.kind <> 'external'
       or exists (select 1
                  from conversation_members theirs
                  join conversations c on c.space_id = theirs.space_id and c.id = theirs.conversation_id and c.deleted_at is null
                  where theirs.space_id = m.space_id
                    and theirs.member_id = m.id
                    and ((c.kind = 'public' and sqlc.narg(guest)::uuid is null)
                         or exists (select 1 from conversation_members mine
                                    where mine.space_id = theirs.space_id and mine.conversation_id = theirs.conversation_id
                                      and mine.member_id = @viewer_id))))
  and (@status::text = '' or m.status = @status::text)
  and (@role::text = '' or m.role = @role::text)
  and (sqlc.narg(role_id)::uuid is null or (m.role = 'member' and m.role_id = sqlc.narg(role_id)::uuid))
  and (sqlc.narg(bots)::boolean is null or (m.kind = 'bot') = sqlc.narg(bots)::boolean)
  and (sqlc.narg(guest)::uuid is null
       or m.id = sqlc.narg(guest)::uuid
       or exists (select 1
                  from conversation_members mine
                  join conversations c on c.space_id = mine.space_id and c.id = mine.conversation_id and c.deleted_at is null
                  join conversation_members theirs
                    on theirs.space_id = mine.space_id and theirs.conversation_id = mine.conversation_id
                  where mine.space_id = m.space_id and mine.member_id = sqlc.narg(guest)::uuid and theirs.member_id = m.id))
  and (sqlc.narg(outside)::uuid is null
       or not exists (select 1 from conversation_members cm
                      where cm.space_id = m.space_id and cm.conversation_id = sqlc.narg(outside)::uuid and cm.member_id = m.id))
  and (sqlc.narg(inside)::uuid is null
       or exists (select 1 from conversation_members cm
                  where cm.space_id = m.space_id and cm.conversation_id = sqlc.narg(inside)::uuid and cm.member_id = m.id))
  and (@search::text = ''
       or position(lower(sqlc.arg(search)::text collate "pg_c_utf8") in lower(coalesce(nullif(m.display_name, ''), a.name, '') collate "pg_c_utf8")) > 0)
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: ListOwnMemberships :many
-- Who the account of the transaction is in its Spaces: active memberships in Spaces that still exist.
-- realtime reads from it the name next to "is typing", whether the member has set themselves away,
-- whether they are a guest, who hears less of the Space (5.8), and by which rules their account is quiet
-- (internal/quiet), with the version of the account that has them. suspended: only
-- an Owner still hears anything of the Space (3.37).
select m.space_id, m.id, m.away, m.role, coalesce(nullif(m.display_name, ''), a.name, '')::text as name,
       (s.suspended_at is not null)::boolean as suspended, a.quiet, a.time_zone, a.version as account_version
from memberships m
join spaces s on s.id = m.space_id and s.deleted_at is null
join accounts a on a.id = m.account_id
where m.account_id = nacho_account()
  and m.status = 'active'
order by m.space_id
limit @max_rows;

-- name: ListQuietRulesOfMembers :many
-- By which rules the accounts of members are quiet (internal/quiet), with the version of the account that has them.
-- A member without an account has no row: a bot, a copy of somebody of another Space, a former member.
select m.id, a.quiet, a.time_zone, a.version as account_version
from memberships m
join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = any(@member_ids::uuid[]);

-- name: ListInvitingMembers :many
-- The active members who may see the invitations of a Space and invite: those with one of the built-in roles that may
-- (authz.RolesWith), and those whose role of the Space has the permission.
select m.id
from memberships m
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.status = 'active'
  and case when m.role = 'member' and m.role_id is not null then @permission::text = any (sr.permissions)
           else m.role = any (@roles::text[]) end
order by m.id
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

-- name: SetMemberDetails :execrows
-- What the member says about themselves on their profile card (specification 3.3); null leaves a field as it is.
update memberships
set title      = coalesce(sqlc.narg('title'), title),
    phone      = coalesce(sqlc.narg('phone'), phone),
    updated_at = now()
where space_id = @space_id
  and id = @id
  and (title <> coalesce(sqlc.narg('title'), title) or phone <> coalesce(sqlc.narg('phone'), phone));

-- name: LockCustomStatus :one
-- The status of a member's own, locked like LockMember.
select role, status, custom_status_emoji, custom_status_emoji_id, custom_status_text, custom_status_until, custom_status_job
from memberships
where space_id = @space_id
  and id = @id
for no key update;

-- name: SetCustomStatus :exec
-- Without an emoji the member has no status; job is the one that ends it.
update memberships
set custom_status_emoji    = @emoji,
    custom_status_emoji_id = sqlc.narg('emoji_id'),
    custom_status_text     = @text,
    custom_status_until    = sqlc.narg('until'),
    custom_status_job      = sqlc.narg('job')
where space_id = @space_id
  and id = @id;

-- name: CountActiveOwners :one
-- An Owner whose account is being deleted no longer counts: they will be gone in a few moments.
select count(*)
from memberships m
where m.space_id = @space_id
  and m.role = 'owner'
  and m.status = 'active'
  and not exists (select 1 from accounts a where a.id = m.account_id and a.deleted_at is not null);

-- name: UpdateMembership :exec
-- ended_at follows the status: set when the membership ends, cleared when the member comes back. It is the time of the
-- clock, not of the transaction (now()): that one may have waited for the lock of the Space while somebody else created
-- an invitation, which has to count as older than the end (EndedSinceInvitation). Under that lock the clock gives the
-- order in which members and invitations change.
-- The status of a member's own goes with the membership (specification 3.13), and so do title and phone (3.3).
-- They go when somebody comes back, too: a pod of a release that does not know them leaves them behind. Whoever writes
-- it says which role of the Space the member has from now on, null for none.
update memberships
set role         = @role,
    role_id      = sqlc.narg('role_id'),
    status       = @status::text,
    display_name = @display_name,
    guest_until  = sqlc.narg('guest_until'),
    ended_at     = case
                       when @status::text <> 'removed' then null
                       when status = 'removed' then ended_at
                       else clock_timestamp()
                   end,
    custom_status_emoji    = case when @status::text = 'removed' then '' else custom_status_emoji end,
    custom_status_emoji_id = case when @status::text = 'removed' then null else custom_status_emoji_id end,
    custom_status_text     = case when @status::text = 'removed' then '' else custom_status_text end,
    custom_status_until    = case when @status::text = 'removed' then null else custom_status_until end,
    custom_status_job      = case when @status::text = 'removed' then null else custom_status_job end,
    title        = case when 'removed' in (@status::text, status) then '' else title end,
    phone        = case when 'removed' in (@status::text, status) then '' else phone end,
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
    role_id      = null,
    status       = 'removed',
    display_name = '',
    away         = false,
    guest_until  = null,
    colors       = null,
    custom_status_emoji    = '',
    custom_status_emoji_id = null,
    custom_status_text     = '',
    custom_status_until    = null,
    custom_status_job      = null,
    title        = '',
    phone        = '',
    ended_at     = case when status = 'removed' then coalesce(ended_at, updated_at) else clock_timestamp() end,
    updated_at   = now()
where space_id = @space_id
  and id = @id;

-- name: SharesConversation :one
-- Whether two members of a Space belong to one conversation that is not deleted: what a guest needs to see
-- somebody (specification 3.3).
select exists (select 1
               from conversation_members mine
               join conversations c on c.space_id = mine.space_id and c.id = mine.conversation_id and c.deleted_at is null
               join conversation_members theirs
                 on theirs.space_id = mine.space_id and theirs.conversation_id = mine.conversation_id
               where mine.space_id = @space_id
                 and mine.member_id = @member_id
                 and theirs.member_id = @other_id);

-- name: CountVisibleMembersIn :one
-- How many of the given members a guest sees: those who share a conversation with them.
select count(*)
from memberships m
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and exists (select 1
              from conversation_members mine
              join conversations c on c.space_id = mine.space_id and c.id = mine.conversation_id and c.deleted_at is null
              join conversation_members theirs
                on theirs.space_id = mine.space_id and theirs.conversation_id = mine.conversation_id
              where mine.space_id = m.space_id and mine.member_id = @guest_id and theirs.member_id = m.id);

-- name: ListVisibleMemberIDs :many
-- Of the given members, those a guest sees: themselves and whoever shares a conversation with them.
select m.id
from memberships m
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and (m.id = @guest_id
       or exists (select 1
                  from conversation_members mine
                  join conversations c on c.space_id = mine.space_id and c.id = mine.conversation_id and c.deleted_at is null
                  join conversation_members theirs
                    on theirs.space_id = mine.space_id and theirs.conversation_id = mine.conversation_id
                  where mine.space_id = m.space_id and mine.member_id = @guest_id and theirs.member_id = m.id));

-- name: ListContactsOfGuest :many
-- Everybody a guest shares a conversation with, the guest left out: whose status the connection of the
-- guest may hear (specification 5.8). max_rows bounds it.
select distinct theirs.member_id
from conversation_members mine
join conversations c on c.space_id = mine.space_id and c.id = mine.conversation_id and c.deleted_at is null
join conversation_members theirs on theirs.space_id = mine.space_id and theirs.conversation_id = mine.conversation_id
where mine.space_id = @space_id
  and mine.member_id = @guest_id
  and theirs.member_id <> @guest_id
limit @max_rows;

-- name: ListGuestsSharingWith :many
-- The active guests who share a conversation with one of the given members: they hear of a change to them
-- on their own subject, since they do not listen to the whole Space (specification 5.8). max_rows bounds it.
select distinct g.id
from memberships g
join conversation_members theirs on theirs.space_id = g.space_id and theirs.member_id = g.id
join conversations c on c.space_id = theirs.space_id and c.id = theirs.conversation_id and c.deleted_at is null
join conversation_members cm on cm.space_id = theirs.space_id and cm.conversation_id = theirs.conversation_id
where g.space_id = @space_id
  and g.role = 'guest'
  and g.status = 'active'
  and cm.member_id = any (@member_ids::uuid[])
  and g.id <> all (@member_ids::uuid[])
limit @max_rows;

-- name: CountMembersAndGuests :one
-- The numbers of a Space: its active members, guests not counted, and its active guests. They count people:
-- a bot is a member without an account and takes nobody's place (specification 3.22).
select (count(*) filter (where role <> 'guest'))::integer as members,
       (count(*) filter (where role = 'guest'))::integer as guests
from memberships
where space_id = @space_id
  and status = 'active'
  and kind = 'person';

-- name: GuestsDue :many
-- Across all Spaces; the schema answers this through a function of its own.
select space_id::uuid as space_id, member_id::uuid as member_id
from nacho_guests_due(@max_rows);
