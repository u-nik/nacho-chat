-- name: SetAccountAvatar :exec
-- One image per account; a new one replaces the old one.
insert into account_avatars (account_id, id, media_type, data)
values (@account_id, @id, @media_type, @data)
on conflict (account_id) do update
    set id         = excluded.id,
        media_type = excluded.media_type,
        data       = excluded.data,
        created_at = now();

-- name: DeleteAccountAvatar :exec
delete from account_avatars
where account_id = @account_id;

-- name: NoteAccountAvatar :one
-- Records on the account which image applies, or that none does. The version of the profile does not count
-- up: it belongs to what the profile form saves.
update accounts
set avatar_id  = sqlc.narg('avatar_id'),
    updated_at = now()
where id = @id
returning id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id;

-- name: GetAccountAvatar :one
select id, media_type, data
from account_avatars
where account_id = @account_id;

-- name: GetMemberAvatar :one
-- The image of the account behind a member of the Space, including a former one: messages still point to it. A
-- bot has no account; its picture is its own.
select v.id, v.media_type, v.data
from memberships m
join account_avatars v on v.account_id = m.account_id
where m.space_id = @space_id
  and m.id = @member_id
union all
select p.id, p.media_type, p.data
from bot_pictures p
where p.space_id = @space_id
  and p.member_id = @member_id;

-- name: SetSpaceIcon :exec
insert into space_icons (space_id, id, media_type, data)
values (@space_id, @id, @media_type, @data)
on conflict (space_id) do update
    set id         = excluded.id,
        media_type = excluded.media_type,
        data       = excluded.data,
        created_at = now();

-- name: DeleteSpaceIcon :exec
delete from space_icons
where space_id = @space_id;

-- name: NoteSpaceIcon :one
-- Like NoteAccountAvatar, for the Space.
update spaces
set icon_image_id = sqlc.narg('icon_image_id'),
    updated_at    = now()
where id = @id
returning *;

-- name: GetSpaceIcon :one
select id, media_type, data
from space_icons
where space_id = @space_id;
