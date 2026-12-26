-- name: ListSpaceDomains :many
-- At most as many as a Space may have (spaces.MaxDomainsPerSpace), the oldest first.
select *
from space_domains
where space_id = @space_id
order by created_at, id;

-- name: GetSpaceDomain :one
-- A domain changes only under the lock of its Space: whoever holds that needs no other.
select *
from space_domains
where space_id = @space_id
  and id = @id;

-- name: CreateSpaceDomain :one
-- Only under the lock of the Space, which counts its domains and looks for this one before.
insert into space_domains (space_id, id, domain, display, value)
values (@space_id, @id, @domain, @display, @value)
returning *;

-- name: DeleteSpaceDomain :one
delete from space_domains
where space_id = @space_id
  and id = @id
returning *;

-- name: ProveSpaceDomain :one
-- The record was found: for the first time, or again after the domain had lapsed.
update space_domains
set state         = 'proven',
    proven_at     = @seen_at::timestamptz,
    last_seen_at  = @seen_at::timestamptz,
    missing_since = null,
    next_check_at = @next_check_at::timestamptz
where space_id = @space_id
  and id = @id
returning *;

-- name: SeeSpaceDomain :one
-- The record of a proven domain is there.
update space_domains
set last_seen_at  = @seen_at::timestamptz,
    missing_since = null,
    next_check_at = @next_check_at::timestamptz
where space_id = @space_id
  and id = @id
  and state = 'proven'
returning *;

-- name: MissSpaceDomain :one
-- The record of a proven domain is not there.
update space_domains
set missing_since = @missing_since::timestamptz,
    next_check_at = @next_check_at::timestamptz
where space_id = @space_id
  and id = @id
  and state = 'proven'
returning *;

-- name: LapseSpaceDomain :one
update space_domains
set state         = 'lapsed',
    next_check_at = null
where space_id = @space_id
  and id = @id
  and state = 'proven'
returning *;

-- name: PostponeSpaceDomainCheck :exec
-- The DNS gave no answer: that says nothing about the record.
update space_domains
set next_check_at = @next_check_at::timestamptz
where space_id = @space_id
  and id = @id
  and state = 'proven';

-- name: SpaceDomainsDue :many
-- Across all Spaces; the schema answers this through a function of its own.
select space_id::uuid as space_id, domain_id::uuid as domain_id
from nacho_space_domains_due(@max_rows);

-- name: ListAccountsOfDomain :many
-- The accounts with an address under a domain that never belonged to the Space: whom it is offered to while the domain
-- is proven (nacho_joinable_spaces).
select a.id
from accounts a
where a.deleted_at is null
  and a.email <> ''
  and nacho_address_domain(a.email) in (@domain::text, @display::text)
  and not exists (select 1 from memberships m where m.space_id = @space_id and m.account_id = a.id)
order by a.id
limit @max_rows;

-- name: ListJoinableSpaces :many
-- The Spaces that the domain of the address of the transaction's account opens to it, in the order in which they were
-- created. The schema answers this through a function of its own: until the account has joined, it sees none of them.
-- icon_image_id is the zero ID for a Space without a picture.
select space_id::uuid as space_id, name::text as name, icon::text as icon,
       coalesce(icon_image_id, '00000000-0000-0000-0000-000000000000')::uuid as icon_image_id
from nacho_joinable_spaces()
where space_id > @after_id::uuid
order by space_id
limit @max_rows;

-- name: GetJoinableSpace :one
-- Whether the Space is among them, and through which domain.
select domain::text as domain
from nacho_joinable_spaces()
where space_id = @space_id::uuid;

-- name: GetJoinableSpaceIcon :one
select id::uuid as id, media_type::text as media_type, data::bytea as data
from nacho_joinable_space_icon(@space_id::uuid);
