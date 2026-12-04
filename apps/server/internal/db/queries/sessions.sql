-- name: CreateSession :exec
insert into sessions (id, token_hash, account_id, refresh_token, token_expires_at, expires_at)
values (@id, @token_hash, @account_id, @refresh_token, @token_expires_at, @expires_at);

-- name: GetSessionByTokenHash :one
select s.id, s.account_id, s.refresh_token, s.token_expires_at, a.email
from sessions s
join accounts a on a.id = s.account_id
where s.token_hash = @token_hash
  and s.expires_at > now();

-- name: UpdateSessionTokens :exec
update sessions
set refresh_token    = @refresh_token,
    token_expires_at = @token_expires_at,
    expires_at       = @expires_at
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
