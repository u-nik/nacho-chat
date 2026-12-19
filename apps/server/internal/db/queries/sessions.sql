-- name: CreateSession :exec
insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at, expires_at,
                      identity_provider, keycloak_session_id, platform_admin)
values (@id, @token_hash, @account_id, @refresh_token, @token_expires_at, @expires_at,
        @identity_provider, @keycloak_session_id, @platform_admin);

-- name: GetSessionByTokenHash :one
select s.id, s.account_id, s.refresh_token, s.token_expires_at, s.platform_admin, a.email
from sessions s
join accounts a on a.id = s.account_id
where s.token_hash = @token_hash
  and s.expires_at > now();

-- name: UpdateSessionTokens :exec
-- A renewal without an ID token says nothing about the role (null): the session keeps what it knew.
update sessions
set refresh_token    = @refresh_token,
    token_expires_at = @token_expires_at,
    expires_at       = @expires_at,
    platform_admin   = coalesce(sqlc.narg(platform_admin)::boolean, platform_admin)
where id = @id;

-- name: PostponeSessionRefresh :exec
update sessions
set token_expires_at = @token_expires_at
where id = @id;

-- name: DeleteSession :one
delete from sessions
where id = @id
returning refresh_token;

-- name: SessionIsActive :one
select exists (select 1 from sessions where id = @id and expires_at > now());

-- name: DeleteExpiredSessions :execrows
delete from sessions
where expires_at <= now();

-- name: DeleteSessionsOfProviderSession :many
-- Keycloak has ended its session; all sessions that depend on it end with it.
delete from sessions
where keycloak_session_id = @keycloak_session_id
  and keycloak_session_id <> ''
returning id;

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
insert into sessions as created (id, token_hash, account_id, refresh_token, token_expires_at, expires_at,
                                 identity_provider, keycloak_session_id, platform_admin)
select @id, @token_hash, origin.account_id, origin.refresh_token, origin.token_expires_at, origin.expires_at,
       origin.identity_provider, origin.keycloak_session_id, origin.platform_admin
from sessions origin
join accounts account on account.id = origin.account_id
where origin.id = @from_id
  and origin.expires_at > now()
  and account.deleted_at is null
-- Waits for a deletion of the account that is under way, which then ends this session with the others.
for share of account
returning created.id;

-- name: DeleteExpiredAppSignInCodes :execrows
delete from app_sign_in_codes
where expires_at <= now();
