-- name: CreateCustomCommand :exec
insert into custom_commands (space_id, id, name, description, usage_hint, url, mentions, member_id, secret, created_by)
values (@space_id, @id, @name, @description, @usage_hint, @url, @mentions, @member_id, @secret, @created_by);

-- name: CountCustomCommands :one
-- The commands of a Space. The caller holds the lock of the Space.
select count(*)
from custom_commands
where space_id = @space_id;

-- name: CustomCommandNameTaken :one
-- Whether another command of the Space has this name.
select exists (select 1
               from custom_commands
               where space_id = @space_id
                 and name = @name
                 and id <> @id)::boolean;

-- name: GetCustomCommand :one
-- One command of the Space, with whether its bot is still there.
select c.id, c.name, c.description, c.usage_hint, c.url, c.mentions, c.member_id, c.created_by, c.created_at,
       c.version, (m.status = 'active')::boolean as bot_active
from custom_commands c
join memberships m on m.space_id = c.space_id and m.id = c.member_id
where c.space_id = @space_id
  and c.id = @id;

-- name: ListCustomCommands :many
-- The commands of a Space by name, at most as many as a Space may have. The same columns as GetCustomCommand.
select c.id, c.name, c.description, c.usage_hint, c.url, c.mentions, c.member_id, c.created_by, c.created_at,
       c.version, (m.status = 'active')::boolean as bot_active
from custom_commands c
join memberships m on m.space_id = c.space_id and m.id = c.member_id
where c.space_id = @space_id
order by c.name
limit @max_rows;

-- name: LockCustomCommand :one
-- A command that is about to be changed or removed.
select id, version
from custom_commands
where space_id = @space_id
  and id = @id
for update;

-- name: UpdateCustomCommand :exec
update custom_commands
set name        = @name,
    description = @description,
    usage_hint  = @usage_hint,
    url         = @url,
    mentions    = @mentions,
    version     = version + 1
where space_id = @space_id
  and id = @id;

-- name: DeleteCustomCommand :exec
delete from custom_commands
where space_id = @space_id
  and id = @id;

-- name: CustomCommandByName :one
-- The command a name calls, with its sealed secret, if its bot is still there.
select c.id, c.name, c.url, c.mentions, c.member_id, c.secret
from custom_commands c
join memberships m on m.space_id = c.space_id and m.id = c.member_id
where c.space_id = @space_id
  and c.name = @name
  and m.status = 'active';

-- name: CustomCommandBot :one
-- The bot a command answers as, if the command and its bot are still there: the answer to a call is posted only then.
-- The share lock keeps the command until the answer is posted: removing it waits for that.
select c.member_id
from custom_commands c
join memberships m on m.space_id = c.space_id and m.id = c.member_id
where c.space_id = @space_id
  and c.id = @id
  and m.status = 'active'
for key share of c;

-- name: CountCustomCommandsOfBot :one
-- The commands that answer as a bot: whoever lists commands shows the bot's name with them.
select count(*)
from custom_commands
where space_id = @space_id
  and member_id = @member_id;

-- name: CreateCommandResponse :exec
insert into command_responses (space_id, id, command_id, conversation_id, thread_root_id, member_id, account_id,
                               secret_hash, uses_left, expires_at)
values (@space_id, @id, @command_id, @conversation_id, sqlc.narg('thread_root_id'), @member_id, @account_id,
        @secret_hash, @uses_left, @expires_at);

-- name: CommandResponseOf :one
-- The answer address of a call, with the hash of its secret, before anybody knows its Space
-- (nacho_command_response); nothing for one that ran out or was used up, or whose command, bot, member, conversation
-- or Space is gone.
select space_id, id, command_id, conversation_id, thread_root_id, account_id, secret_hash
from nacho_command_response(@id::uuid);

-- name: UseCommandResponse :one
-- Takes one use of an answer address that is still valid and whose bot is still there, and returns where it posts
-- and as whom; nothing if it ran out in the meantime.
update command_responses r
set uses_left = r.uses_left - 1
from custom_commands c
join memberships m on m.space_id = c.space_id and m.id = c.member_id
where r.space_id = @space_id
  and r.id = @id
  and r.uses_left > 0
  and r.expires_at > now()
  and c.space_id = r.space_id
  and c.id = r.command_id
  and m.status = 'active'
returning r.conversation_id, r.thread_root_id, r.member_id, c.member_id as bot_id;

-- name: RemoveExpiredCommandResponses :one
select nacho_remove_expired_command_responses(@expired_before, @max_rows);
