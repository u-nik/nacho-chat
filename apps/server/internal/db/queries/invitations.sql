-- name: UpsertEmailInvitation :one
-- There is one open invitation per Space and address; inviting again renews token and expiry, and what it
-- gives: the role and, for a guest, the end date (the channels are rows of their own). created_at and renewed_at are
-- the time of the clock, here and below, like the end of a membership they are compared with (UpdateMembership).
insert into invitations (space_id, id, kind, email, token_hash, created_by, invited_by_name, created_at, expires_at,
                         max_uses, role, guest_until)
values (@space_id, @id, 'email', @email, @token_hash, @created_by, @invited_by_name, clock_timestamp(), @expires_at,
        1, @role, sqlc.narg('guest_until'))
on conflict (space_id, lower(email)) where kind = 'email' and revoked_at is null and uses = 0
    do update set token_hash      = excluded.token_hash,
                  created_by      = excluded.created_by,
                  invited_by_name = excluded.invited_by_name,
                  expires_at      = excluded.expires_at,
                  role            = excluded.role,
                  guest_until     = excluded.guest_until,
                  renewed_at      = clock_timestamp()
returning *;

-- name: ClearInvitationChannels :exec
delete from invitation_channels
where space_id = @space_id
  and invitation_id = @invitation_id;

-- name: AddInvitationChannels :exec
insert into invitation_channels (space_id, invitation_id, conversation_id)
select @space_id, @invitation_id, unnest(@conversation_ids::uuid[])
on conflict do nothing;

-- name: ListInvitationChannels :many
-- The channels of the given invitations that still exist, for whoever manages invitations, each with whether the
-- reader sees it: a public channel, or one they belong to. A private channel of others stays invisible to them
-- (specification 3.3): the caller counts it and hands on nothing else of it. A test in internal/tenant pins who
-- calls this.
select ic.invitation_id, ic.conversation_id,
       (c.kind = 'public' or exists (select 1
                                     from conversation_members cm
                                     where cm.space_id = c.space_id
                                       and cm.conversation_id = c.id
                                       and cm.member_id = @member_id))::boolean as visible
from invitation_channels ic
join conversations c on c.space_id = ic.space_id and c.id = ic.conversation_id and c.deleted_at is null
where ic.space_id = @space_id
  and ic.invitation_id = any (@invitation_ids::uuid[])
order by ic.invitation_id, ic.conversation_id;

-- name: RemoveClosedInvitations :one
select nacho_remove_closed_invitations(@closed_before, @max_rows);

-- name: CreateLinkInvitation :one
insert into invitations (space_id, id, kind, token_hash, created_by, invited_by_name, created_at, expires_at, max_uses)
values (@space_id, @id, 'link', @token_hash, @created_by, @invited_by_name, clock_timestamp(), @expires_at,
        sqlc.narg('max_uses'))
returning *;

-- name: GetOpenInvitation :one
select *
from invitations
where space_id = @space_id
  and id = @id
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses)
  and (guest_until is null or guest_until > now());

-- name: HasOpenInvitationTo :one
-- Whether the Space has an open invitation to the address, which inviting it again renews (UpsertEmailInvitation).
select exists (select 1
               from invitations
               where space_id = @space_id
                 and kind = 'email'
                 and lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
                 and revoked_at is null
                 and uses = 0
                 and expires_at > now()
                 and (guest_until is null or guest_until > now()));

-- name: GetInvitationForDelivery :one
-- What worker needs for the email; an invitation revoked or accepted in the meantime returns nothing.
select i.email, i.token_hash, i.invited_by_name, i.expires_at, s.name as space_name
from invitations i
join spaces s on s.id = i.space_id
where i.space_id = @space_id
  and i.id = @id
  and i.kind = 'email'
  and i.revoked_at is null
  and i.uses = 0
  and i.expires_at > now()
  and (i.guest_until is null or i.guest_until > now())
  and s.deleted_at is null
  and s.suspended_at is null;

-- name: GetInvitationByTokenHash :one
-- Without a lock: as long as the transaction is not in the Space of the invitation, Row-Level Security lets
-- it read the invitation but not lock it. The state only counts after LockInvitation.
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
-- The newest first; before_created_at and before_id are the last entry of the previous page.
select *
from invitations
where space_id = @space_id
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses)
  and (guest_until is null or guest_until > now())
  and (created_at, id) < (@before_created_at::timestamptz, @before_id::uuid)
order by created_at desc, id desc
limit @max_rows;

-- name: ListInvitationsForEmail :many
-- Open invitations to the address of an account across all Spaces, the one that expires first first. Spaces
-- in which the account is already a member are missing: there is nothing left to accept there. So are invitations
-- from before the end of the account's membership, which nobody comes back through (EndedSinceInvitation).
select i.id, i.invited_by_name, i.expires_at, i.role, s.name as space_name, s.icon as space_icon,
       s.icon_image_id as space_icon_image_id
from invitations i
join spaces s on s.id = i.space_id
where i.kind = 'email'
  and lower(i.email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and i.revoked_at is null
  and i.uses = 0
  and i.expires_at > now()
  and (i.guest_until is null or i.guest_until > now())
  and s.deleted_at is null
  and s.suspended_at is null
  and not exists (select 1 from memberships m
                  where m.space_id = i.space_id and m.account_id = @account_id
                    and (m.status = 'active'
                         or (m.status = 'removed'
                             and greatest(m.ended_at, m.updated_at) >= coalesce(i.renewed_at, i.created_at))))
  and (i.expires_at, i.id) > (@after_expires_at::timestamptz, @after_id::uuid)
order by i.expires_at, i.id
limit @max_rows;

-- name: GetInvitedSpaceIcon :one
-- The image of the Space behind an open invitation to the address of an account, under the conditions of
-- ListInvitationsForEmail: whoever is offered the invitation there gets the image here, and nobody else.
select c.id, c.media_type, c.data
from invitations i
join spaces s on s.id = i.space_id
join space_icons c on c.space_id = i.space_id
where i.id = @id
  and i.kind = 'email'
  and lower(i.email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and i.revoked_at is null
  and i.uses = 0
  and i.expires_at > now()
  and (i.guest_until is null or i.guest_until > now())
  and s.deleted_at is null
  and s.suspended_at is null
  and not exists (select 1 from memberships m
                  where m.space_id = i.space_id and m.account_id = @account_id
                    and (m.status = 'active'
                         or (m.status = 'removed'
                             and greatest(m.ended_at, m.updated_at) >= coalesce(i.renewed_at, i.created_at))));

-- name: RevokeInvitation :one
-- Returns no row if the invitation is no longer open; email is the invited address, empty for a link.
update invitations
set revoked_at = now()
where space_id = @space_id
  and id = @id
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses)
  and (guest_until is null or guest_until > now())
returning email;

-- name: RenewEmailInvitation :one
update invitations
set token_hash      = @token_hash,
    expires_at      = @expires_at,
    created_by      = @created_by,
    invited_by_name = @invited_by_name,
    renewed_at      = clock_timestamp()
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
-- Whether an email invitation goes to this address. The database compares case everywhere, so that there is
-- exactly one interpretation.
select exists (select 1
               from invitations
               where space_id = @space_id
                 and id = @id
                 and kind = 'email'
                 and lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8"));

-- name: EndedSinceInvitation :one
-- Whether the account's membership in the Space ended after the invitation was made, or renewed for the last time: such
-- an invitation does not bring them back (specification 3.4). A pod of the previous release ends a membership without
-- noting ended_at, or leaves an older one there; updated_at then is the end. ListInvitationsForEmail and
-- GetInvitedSpaceIcon hold the same condition.
select exists (select 1
               from invitations i
               join memberships m on m.space_id = i.space_id and m.account_id = @account_id and m.status = 'removed'
               where i.space_id = @space_id
                 and i.id = @id
                 and greatest(m.ended_at, m.updated_at) >= coalesce(i.renewed_at, i.created_at));

-- name: CountOpenInvitationsOf :one
-- How many invitations somebody created, or renewed last, that are still open as in ListOpenInvitations.
select count(*)
from invitations
where space_id = @space_id
  and created_by = @created_by
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses)
  and (guest_until is null or guest_until > now());

-- name: RevokeInvitationsOf :many
-- RevokeInvitation for everything CountOpenInvitationsOf counts. The caller holds the lock of the Space, under which
-- alone invitations change, so there is no order to keep between the rows.
update invitations
set revoked_at = now()
where space_id = @space_id
  and created_by = @created_by
  and revoked_at is null
  and expires_at > now()
  and (max_uses is null or uses < max_uses)
  and (guest_until is null or guest_until > now())
returning id, email;

-- name: ForgetInviterName :exec
-- The inviter has deleted their account: the invitation no longer names them.
update invitations
set invited_by_name = ''
where space_id = @space_id
  and created_by = @created_by
  and invited_by_name <> '';
