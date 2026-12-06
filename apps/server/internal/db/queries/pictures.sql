-- name: SetAccountAvatar :exec
-- Je Account ein Bild; ein neues ersetzt das alte.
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
-- Nennt am Account, welches Bild gilt, oder dass keines gilt. Die Version des Profils zählt nicht weiter:
-- Sie gilt dem, was das Formular des Profils speichert.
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
-- Das Bild des Accounts hinter einem Mitglied des Space, auch eines früheren: Nachrichten zeigen weiter auf es.
select v.id, v.media_type, v.data
from memberships m
join account_avatars v on v.account_id = m.account_id
where m.space_id = @space_id
  and m.id = @member_id;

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
-- Wie NoteAccountAvatar, für den Space.
update spaces
set icon_image_id = sqlc.narg('icon_image_id'),
    updated_at    = now()
where id = @id
returning *;

-- name: GetSpaceIcon :one
select id, media_type, data
from space_icons
where space_id = @space_id;
