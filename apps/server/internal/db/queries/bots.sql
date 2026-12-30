-- name: CountBots :one
-- The bots of the Space that have not been removed. The caller holds the lock of the Space.
select count(*)
from memberships
where space_id = @space_id
  and kind = 'bot'
  and status <> 'removed';

-- name: CreateBotMembership :exec
-- A bot is a member without an account, with the role Member; its name is its display name.
insert into memberships (space_id, id, account_id, role, status, display_name, kind)
values (@space_id, @id, null, 'member', 'active', @name, 'bot');

-- name: CreateBot :exec
insert into bots (space_id, member_id, description)
values (@space_id, @member_id, @description);

-- name: GetBot :one
select m.id, m.display_name as name, b.description, m.avatar_id, b.version, b.created_at
from bots b
join memberships m on m.space_id = b.space_id and m.id = b.member_id
where b.space_id = @space_id
  and b.member_id = @member_id
  and m.status = 'active';

-- name: ListBots :many
-- By name; after_name and after_id are the last entry of the previous page.
select m.id, m.display_name as name, b.description, m.avatar_id, b.version, b.created_at,
       lower(m.display_name collate name_order)::text as sort_name
from bots b
join memberships m on m.space_id = b.space_id and m.id = b.member_id
where b.space_id = @space_id
  and m.status = 'active'
  and (lower(m.display_name collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(m.display_name collate name_order), m.id
limit @max_rows;

-- name: UpdateBot :exec
-- The version counts what the form of a bot saves: its name, which the membership holds, and its description.
update bots
set description = @description,
    version     = version + 1
where space_id = @space_id
  and member_id = @member_id;

-- name: CreateBotToken :one
insert into api_tokens (space_id, id, member_id, name, token_hash, scopes, expires_at)
values (@space_id, @id, @member_id, @name, @token_hash, @scopes::text[], sqlc.narg('expires_at'))
returning id, name, scopes, created_at, expires_at, last_used_at;

-- name: CountValidBotTokens :one
-- The tokens of a bot that are neither revoked nor expired. The caller holds the lock of the Space.
select count(*)
from api_tokens
where space_id = @space_id
  and member_id = @member_id
  and revoked_at is null
  and (expires_at is null or expires_at > now());

-- name: ListBotTokens :many
-- The tokens of a bot that are not revoked, expired ones included: the valid ones first, so that no pile of
-- expired ones pushes a valid one out of the page, and each the newest first.
select id, name, scopes, created_at, expires_at, last_used_at
from api_tokens
where space_id = @space_id
  and member_id = @member_id
  and revoked_at is null
order by (expires_at is not null and expires_at <= now()), created_at desc, id desc
limit @max_rows;

-- name: GetBotToken :one
select id, name, scopes, created_at, expires_at, last_used_at
from api_tokens
where space_id = @space_id
  and member_id = @member_id
  and id = @id
  and revoked_at is null;

-- name: RevokeBotToken :execrows
update api_tokens
set revoked_at = now()
where space_id = @space_id
  and member_id = @member_id
  and id = @id
  and revoked_at is null;

-- name: RevokeTokensOfBot :many
-- Everything a bot that is being removed could still act with.
update api_tokens d
set revoked_at = now()
where d.space_id = @space_id
  and d.id in (select l.id
               from api_tokens l
               where l.space_id = @space_id
                 and l.member_id = @member_id
                 and l.revoked_at is null
               order by l.id
               for no key update)
returning d.id;

-- name: ListValidTokensOfSpace :many
-- The tokens of all bots of the Space that are neither revoked nor expired.
select id
from api_tokens
where space_id = @space_id
  and revoked_at is null
  and (expires_at is null or expires_at > now());

-- name: TouchBotToken :exec
-- Notes that the token was used in this hour; within the hour, nothing is written again.
update api_tokens
set last_used_at = date_trunc('hour', now())
where space_id = @space_id
  and id = @id
  and (last_used_at is null or last_used_at < date_trunc('hour', now()));

-- name: BotTokenIsValid :one
-- Whether the token still counts. The transaction is bound to the Space as the bot, which checks the bot.
select exists (select 1
               from api_tokens
               where space_id = @space_id
                 and id = @id
                 and revoked_at is null
                 and (expires_at is null or expires_at > now()));

-- name: BotOfToken :one
-- Who acts with the token whose hash a request presents (nacho_bot_of_token); nothing for a token that does not
-- count.
select space_id, id, member_id, scopes, last_used_at
from nacho_bot_of_token(@presented::bytea);
