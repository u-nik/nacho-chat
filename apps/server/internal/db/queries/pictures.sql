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
returning id, email, name, locale, version, created_at, notify_browser, notify_push, notify_email, avatar_id,
          emoji_skin_tone, notify_sound, color_scheme, time_zone, time_zone_chosen, quiet, show_local_time, show_seen;

-- name: GetAccountAvatar :one
select id, media_type, data
from account_avatars
where account_id = @account_id;

-- name: GetMemberAvatar :one
-- The image a member of the Space shows: their own in the Space, otherwise that of their account, including for a
-- former member: messages still point to them.
select coalesce(o.id, v.id)::uuid as id,
       coalesce(o.media_type, v.media_type)::text as media_type,
       coalesce(o.data, v.data)::bytea as data
from memberships m
left join member_avatars o on o.space_id = m.space_id and o.member_id = m.id
left join account_avatars v on v.account_id = m.account_id
where m.space_id = @space_id
  and m.id = @member_id
  and (o.id is not null or v.id is not null);

-- name: SetMemberAvatar :exec
-- One image per member and Space; a new one replaces the old one.
insert into member_avatars (space_id, member_id, id, media_type, data)
values (@space_id, @member_id, @id, @media_type, @data)
on conflict (space_id, member_id) do update
    set id         = excluded.id,
        media_type = excluded.media_type,
        data       = excluded.data,
        created_at = now();

-- name: NoteMemberAvatar :exec
-- Like NoteAccountAvatar, for the image of a member in the Space.
update memberships
set avatar_id  = sqlc.narg('avatar_id'),
    updated_at = now()
where space_id = @space_id
  and id = @id;

-- name: DeleteMemberAvatar :exec
delete from member_avatars
where space_id = @space_id
  and member_id = @member_id;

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
