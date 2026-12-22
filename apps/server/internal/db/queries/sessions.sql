-- name: CreateSession :exec
insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at, expires_at,
                      identity_provider, keycloak_session_id, platform_admin)
values (@id, @token_hash, @account_id, @refresh_token, @token_expires_at, @expires_at,
        @identity_provider, @keycloak_session_id, @platform_admin);

-- name: GetSessionByTokenHash :one
select s.id, s.account_id, s.refresh_token, s.token_expires_at, s.expires_at, s.created_at, s.platform_admin, a.email,
       s.identity_provider
from sessions s
join accounts a on a.id = s.account_id
where s.token_hash = @token_hash
  and s.expires_at > now();

-- name: UpdateSessionTokens :exec
-- A renewal without an ID token says nothing about the role (null): the session keeps what it knew. One that became a
-- session of Nacho's own meanwhile, by unlinking its provider, stays one.
update sessions
set refresh_token    = @refresh_token,
    token_expires_at = @token_expires_at,
    expires_at       = @expires_at,
    platform_admin   = coalesce(sqlc.narg(platform_admin)::boolean, platform_admin)
where id = @id
  and octet_length(refresh_token) > 0;

-- name: ExtendOwnSession :exec
-- A session of Nacho's own, without a refresh token (specification 5.3): its end without activity moves forward, and
-- token_expires_at with it, so that a pod of the previous release never tries to renew it. Never backwards.
update sessions
set expires_at       = @expires_at,
    token_expires_at = @expires_at
where id = @id
  and octet_length(refresh_token) = 0
  and expires_at < @expires_at;

-- name: PostponeSessionRefresh :exec
update sessions
set token_expires_at = @token_expires_at
where id = @id;

-- name: DeleteSession :one
delete from sessions
where id = @id
returning refresh_token;

-- name: LockSessionWithCopies :many
-- Before DeleteSessionWithCopies, in its transaction, as LockSessionsOfProviderSession: waits for a copy of one of
-- these sessions that is under way (CreateSessionFrom), so that the deletion, a statement of its own after it, sees
-- the copy and ends it.
select s.id
from sessions s
where s.id = @id
   or s.keycloak_session_id = (select signed_out.keycloak_session_id
                               from sessions signed_out
                               where signed_out.id = @id
                                 and signed_out.keycloak_session_id <> '')
order by s.id
for update of s;

-- name: DeleteSessionWithCopies :many
-- A sign-out: the session, and with it those on the same sign-in at Keycloak, the desktop app's copy among them
-- (specification 5.3). Keycloak's report through the back channel would end them a moment later; here they end at
-- once. `own` marks the row of the session itself, whose refresh token ends the sign-in at Keycloak.
delete from sessions s
where s.id = @id
   or s.keycloak_session_id = (select signed_out.keycloak_session_id
                               from sessions signed_out
                               where signed_out.id = @id
                                 and signed_out.keycloak_session_id <> '')
returning s.id, s.refresh_token, s.identity_provider, (s.id = @id)::boolean as own;

-- name: SessionIsActive :one
select exists (select 1 from sessions where id = @id and expires_at > now());

-- name: DeleteExpiredSessions :execrows
delete from sessions
where expires_at <= now();

-- name: LockSessionsOfProviderSession :many
-- Before DeleteSessionsOfProviderSession, in its transaction: waits for a copy of one of these sessions that is
-- under way (CreateSessionFrom), so that the deletion, a statement of its own after it, sees the copy and ends it.
select id
from sessions
where keycloak_session_id = @keycloak_session_id
  and keycloak_session_id <> ''
order by id
for update;

-- name: DeleteSessionsOfProviderSession :many
-- Keycloak has ended its session; all sessions that depend on it end with it.
delete from sessions
where keycloak_session_id = @keycloak_session_id
  and keycloak_session_id <> ''
returning id;

-- name: LockSessionsOfAccountByProviderID :many
-- Before DeleteSessionsOfAccountByProviderID, in its transaction, as LockSessionsOfProviderSession.
select s.id
from sessions s
join accounts a on a.id = s.account_id
where a.keycloak_id = @keycloak_id
order by s.id
for update of s;

-- name: DeleteSessionsOfAccountByProviderID :many
-- Keycloak has ended all sessions of a person.
delete from sessions s
using accounts a
where a.id = s.account_id
  and a.keycloak_id = @keycloak_id
returning s.id;

-- name: DeleteSessionsOfAccount :many
-- All sessions of an account whose deletion begins.
delete from sessions
where account_id = @account_id
returning id;

-- name: ReplaceAppSignInCode :exec
-- The code with which the person hands the desktop app a sign-in from this browser's session (specification 5.3). A
-- new one replaces the one the session still has.
insert into app_sign_in_codes (code_hash, session_id, challenge, expires_at)
values (@code_hash, @session_id, @challenge, @expires_at)
on conflict (session_id) do update
set code_hash  = excluded.code_hash,
    challenge  = excluded.challenge,
    expires_at = excluded.expires_at,
    created_at = now();

-- name: TakeAppSignInCode :one
-- A code holds once: whoever presents it uses it up, whether it is still valid or not.
delete from app_sign_in_codes
where code_hash = @code_hash
returning session_id, challenge, expires_at;

-- name: CreateSessionFrom :one
-- The app's session of its own, on the same sign-in at Keycloak as the session whose code it presented: signing out
-- there ends both (specification 5.3). Nothing if that session has ended or its account is being deleted.
-- It keeps the start of the session it copies: a session of Nacho's own ends 90 days after the sign-in, however
-- often it is copied (specification 5.3).
insert into sessions as created (id, token_hash, account_id, refresh_token, token_expires_at, expires_at,
                                 identity_provider, keycloak_session_id, platform_admin, created_at)
select @id, @token_hash, origin.account_id, origin.refresh_token, origin.token_expires_at, origin.expires_at,
       origin.identity_provider, origin.keycloak_session_id, origin.platform_admin, origin.created_at
from sessions origin
join accounts account on account.id = origin.account_id
where origin.id = @from_id
  and origin.expires_at > now()
  and account.deleted_at is null
-- Waits for a deletion of the account that is under way, which then ends this session with the others, and for
-- an end of the session at Keycloak (EndByProvider), after which there is nothing left to copy. One that begins
-- later waits for this copy and ends it too. The account first, then the session: the order in which the
-- deletion of an account locks them.
for share of account, origin
returning created.id;

-- name: DeleteExpiredAppSignInCodes :execrows
delete from app_sign_in_codes
where expires_at <= now();

-- name: DeleteExpiredEmailLinks :execrows
-- The links in emails that nobody used in time (specification 5.3).
delete from email_links
where expires_at <= now();

-- name: LockSessionsOfAccount :many
-- Before DeleteSessionsOfAccountForEnd, in its transaction, as LockSessionsOfProviderSession: waits for a copy for the
-- desktop app that is under way, so that the deletion, a statement of its own after it, sees the copy. keep is the
-- session that stays, or the nil UUID.
select id
from sessions
where account_id = @account_id
  and id <> @keep
order by id
for update;

-- name: DeleteSessionsOfAccountForEnd :many
-- The sessions of an account end: every one at a password reset, every one but keep, the one that asks, at a new
-- password (specification 5.3). The refresh token of each ends its sign-in at a provider, where it has one.
delete from sessions
where account_id = @account_id
  and id <> @keep
returning id, refresh_token, identity_provider;

-- name: CreateOwnSession :one
-- A session of Nacho's own, without a refresh token (specification 5.3): token_expires_at equals expires_at, so that no
-- pod renews it. keycloak_session_id names the sign-in, nacho:<uuid>, so that its copy for the desktop app ends with it
-- as copies of a sign-in at Keycloak do. Nothing if the account's deletion has begun; one that begins later waits for
-- this and ends it too.
insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at, expires_at, keycloak_session_id,
                      identity_provider)
select @id, @token_hash, a.id, ''::bytea, @expires_at, @expires_at, @keycloak_session_id, @identity_provider
from accounts a
where a.id = @account_id
  and a.deleted_at is null
for share of a
returning id;

-- name: LockSessionsOfIdentity :many
-- Before DeleteSessionsOfIdentity, as LockSessionsOfProviderSession: the sessions a provider follows for an identity.
select s.id
from sessions s
join account_identities i on i.account_id = s.account_id
where i.provider = @provider
  and i.subject = @subject
  and s.identity_provider = @provider
  and octet_length(s.refresh_token) > 0
order by s.id
for update of s;

-- name: DeleteSessionsOfIdentity :many
-- A provider of the built-in sign-in has ended every session of a person (specification 5.3).
delete from sessions s
using account_identities i
where i.account_id = s.account_id
  and i.provider = @provider
  and i.subject = @subject
  and s.identity_provider = @provider
  and octet_length(s.refresh_token) > 0
returning s.id;

-- name: CreateProviderSession :one
-- A session that a provider of the built-in sign-in follows (specification 5.3): its sealed refresh token, renewed when
-- token_expires_at passes. keycloak_session_id names the sign-in as <provider>:<sid>, so that the provider's report of
-- its end and the copy for the desktop app end with it. Nothing if the account's deletion has begun.
insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at, expires_at, identity_provider,
                      keycloak_session_id)
select @id, @token_hash, a.id, @refresh_token, @token_expires_at, @expires_at, @identity_provider, @keycloak_session_id
from accounts a
where a.id = @account_id
  and a.deleted_at is null
for share of a
returning id;

-- name: LockSessionsOfAccountThrough :many
-- Before DeleteSessionsOfAccountThrough, as LockSessionsOfAccount: the sessions an account signed in through a
-- provider, but keep.
select id
from sessions
where account_id = @account_id
  and identity_provider = @provider
  and id <> @keep
order by id
for update;

-- name: DeleteSessionsOfAccountThrough :many
-- The account unlinked the provider: the sessions it signed in through it end, all but keep, the one that asks.
delete from sessions
where account_id = @account_id
  and identity_provider = @provider
  and id <> @keep
returning id, refresh_token, identity_provider;

