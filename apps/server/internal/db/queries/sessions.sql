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
