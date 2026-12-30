-- name: ListSpacesForConnection :many
-- The Spaces an account may let an application into, for the page that asks: every live one it is an active member of,
-- with what decides whether it is open to applications (specification 3.30).
select sqlc.embed(s), m.role as member_role
from memberships m
join spaces s on s.id = m.space_id
where m.account_id = @account_id
  and m.status = 'active'
  and s.deleted_at is null
  and s.suspended_at is null
order by lower(s.name collate name_order), s.id;

-- name: GetSessionSignIn :one
-- The sign-in of a session: when it began and through which provider.
select created_at, identity_provider
from sessions
where id = @id
  and account_id = @account_id
  and expires_at > now();

-- name: HoldAccount :one
-- Before what is made for an account in its transaction: a reset of the password or a deletion that is under way
-- (LockAccountLinks) comes first and is seen, or waits and then ends what was made. Two confirmations take turns, so
-- that each counts what the other made.
select id
from accounts
where id = @id
  and deleted_at is null
for no key update;

-- name: CountAppConnections :one
-- The connections of an account, and the codes that can still become one.
select ((select count(*) from app_connections c where c.account_id = @account_id and c.expires_at > now())
      + (select count(*) from app_connection_codes o where o.account_id = @account_id and o.expires_at > now()))::integer;

-- name: CreateAppConnectionCode :exec
insert into app_connection_codes (code_hash, account_id, client_id, application, host, redirect_uri, resource, challenge,
                                  scopes, space_ids, identity_provider, expires_at)
values (@code_hash, @account_id, @client_id, @application, @host, @redirect_uri, @resource, @challenge,
        @scopes, @space_ids, @identity_provider, @expires_at);

-- name: PeekAppConnectionCode :one
-- Whose code somebody presents, before the account is known.
select * from nacho_connection_code(@code_hash);

-- name: AppConnectionOfCode :one
-- The connection that was made from a code already.
select * from nacho_connection_of_code(@code_hash);

-- name: TakeAppConnectionCode :one
-- A code holds once: whoever presents it uses it up, whether it is still valid or not.
delete from app_connection_codes
where code_hash = @code_hash
returning *;

-- name: CreateAppConnection :exec
insert into app_connections (id, account_id, client_id, application, host, scopes, identity_provider, code_hash,
                             created_at, expires_at)
values (@id, @account_id, @client_id, @application, @host, @scopes, @identity_provider, @code_hash,
        @created_at, @expires_at);

-- name: HoldActiveMembership :one
-- The person as a member of a Space a connection is about to reach: a removal under way comes first and is seen, or
-- waits and then takes the Space out of the connection. A membership that changed since the person allowed the
-- application does not count: whoever left and came back allows it anew, and nothing else tells the two apart.
select id
from memberships
where space_id = @space_id
  and account_id = @account_id
  and status = 'active'
  and updated_at <= @allowed_at
for share;

-- name: AddAppConnectionSpace :exec
insert into app_connection_spaces (space_id, connection_id, account_id)
values (@space_id, @connection_id, @account_id);

-- name: LeaveAppConnections :exec
-- Whoever leaves a Space, or is removed, takes it out of their connections: coming back does not let an application in
-- again (specification 3.30).
delete from app_connection_spaces d
where d.space_id = @space_id
  and d.connection_id in (select l.connection_id
                          from app_connection_spaces l
                          where l.space_id = @space_id
                            and l.account_id = @account_id
                          order by l.connection_id
                          for update);

-- name: CreateAppConnectionToken :exec
insert into app_connection_tokens (token_hash, connection_id, account_id, kind, expires_at)
values (@token_hash, @connection_id, @account_id, @kind, @expires_at);

-- name: PeekAppConnectionToken :one
-- Whose token somebody presents, before the account is known.
select * from nacho_connection_token(@token_hash);

-- name: GetAppConnection :one
-- The connection a token belongs to: who the application is and what it may do.
select id, account_id, application, host, scopes, created_at, last_used_at
from app_connections
where account_id = @account_id
  and id = @id
  and expires_at > now();

-- name: GetConnectedMembership :one
-- The person as a member of a Space their connection reaches: what GetActiveMembership says, for a connection that was
-- allowed there and has not ended (specification 3.30), with the name of the application.
select m.id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions, m.away, m.colors, c.application
from memberships m
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
join app_connection_spaces r on r.space_id = m.space_id and r.account_id = m.account_id
join app_connections c on c.account_id = r.account_id and c.id = r.connection_id
where m.space_id = @space_id
  and m.account_id = @account_id
  and m.status = 'active'
  and c.id = @connection_id
  and c.expires_at > now();

-- name: ListConnectedSpaces :many
-- The live Spaces a connection was allowed in and the person still is an active member of, with what decides whether
-- they are still open to applications.
select s.id, m.role as member_role, s.members_may_connect_apps
from app_connections c
join app_connection_spaces r on r.account_id = c.account_id and r.connection_id = c.id
join memberships m on m.space_id = r.space_id and m.account_id = r.account_id
join spaces s on s.id = r.space_id
where c.account_id = @account_id
  and c.id = @connection_id
  and c.expires_at > now()
  and m.status = 'active'
  and s.deleted_at is null
  and s.suspended_at is null;

-- name: ListAppConnections :many
-- The connections of an account that have not ended, for its settings and its access request, the newest first.
select id, client_id, application, host, scopes, identity_provider, created_at, last_used_at, expires_at
from app_connections
where account_id = @account_id
  and expires_at > now()
order by created_at desc, id desc;

-- name: ListSpacesOfAppConnections :many
-- The live Spaces the connections of an account were allowed in and the person still is an active member of, with what
-- decides whether they are open to applications at the moment. with_closed adds the suspended ones and those that can
-- still be restored, for the access request.
select r.connection_id, sqlc.embed(s), m.role as member_role
from app_connection_spaces r
join memberships m on m.space_id = r.space_id and m.account_id = r.account_id
join spaces s on s.id = r.space_id
where r.account_id = @account_id
  and m.status = 'active'
  and (@with_closed::boolean or (s.deleted_at is null and s.suspended_at is null))
order by lower(s.name collate name_order), s.id;

-- name: TouchAppConnection :exec
-- A connection that is used holds on longer. Two requests at once write the hour once.
update app_connections
set last_used_at = @hour::timestamptz,
    expires_at = greatest(expires_at, @expires_at::timestamptz)
where account_id = @account_id
  and id = @id
  and expires_at > now()
  and (last_used_at is null or last_used_at < @hour::timestamptz);

-- name: LockAppConnection :one
-- Two attempts with one refresh token take turns: the second finds the token used.
select *
from app_connections
where account_id = @account_id
  and id = @id
  and expires_at > now()
for update;

-- name: UseRefreshToken :execrows
update app_connection_tokens
set used_at = now()
where token_hash = @token_hash
  and account_id = @account_id
  and kind = 'refresh'
  and used_at is null;

-- name: DeleteAppConnectionToken :exec
delete from app_connection_tokens
where token_hash = @token_hash
  and account_id = @account_id;

-- name: EndAppConnections :one
select nacho_end_connections(@account_id, null, sqlc.narg(provider), @reason::text, @by_person)::integer;

-- name: EndAppConnection :one
-- One connection of an account. The codes nobody exchanged yet stay.
select nacho_end_connections(@account_id, @connection_id::uuid, null, @reason::text, @by_person)::integer;

-- name: RemoveExpiredAppConnections :one
select nacho_remove_expired_connections(@max_rows)::integer;
