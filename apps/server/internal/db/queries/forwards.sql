-- name: CreateForward :one
-- What a message that forwards another one carries of it (specification 3.32). The caller has just stored the message,
-- and holds the original for share, so that a deletion of the original finds this copy.
insert into message_forwards (space_id, message_id, original_id, original_conversation_id, author_id, author_name,
                              author_account_id, kind, body, said_at, label_name, label_emoji, via, withheld)
values (@space_id, @message_id, sqlc.narg('original_id'), sqlc.narg('original_conversation_id'), sqlc.narg('author_id'),
        sqlc.narg('author_name'), sqlc.narg('author_account_id'), @kind, @body, @said_at,
        sqlc.narg('label_name'), sqlc.narg('label_emoji'), sqlc.narg('via'), @withheld)
returning *;

-- name: GetForward :one
select *
from message_forwards
where space_id = @space_id
  and message_id = @message_id;

-- name: ListForwardedTexts :many
-- The text each of these messages forwards, for the search index. The caller holds the messages, so nobody clears a
-- copy before the transaction ends.
select message_id, body
from message_forwards
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
  and body <> '';

-- name: ListForwards :many
-- What these messages carry of others, for a reader. gone: the original was deleted, or its channel was, whether or
-- not the job that clears the copy has come by. Where somebody passed on what came from another Space (no author_id),
-- the message that brought it stands for the original, and is as good as deleted once it has lost it itself.
-- origin_kind is the kind of the conversation the original stands in, null for one that is gone and for an original of
-- another Space. reads: the reader belongs to that conversation, and the original itself stands there; only then may
-- they learn which one it is.
select sqlc.embed(f),
       (f.cleared_at is not null
        or (f.original_id is not null
            and (o.id is null or o.deleted_at is not null or c.id is null or c.deleted_at is not null
                 or (f.author_id is null and b.cleared_at is not null))))::boolean as gone,
       c.kind as origin_kind,
       (f.author_id is not null and cm.member_id is not null)::boolean as reads
from message_forwards f
left join messages o on o.space_id = f.space_id and o.id = f.original_id
left join conversations c on c.space_id = f.space_id and c.id = o.conversation_id
left join message_forwards b on b.space_id = f.space_id and b.message_id = f.original_id
left join conversation_members cm on cm.space_id = f.space_id and cm.conversation_id = c.id and cm.member_id = @reader_id
where f.space_id = @space_id
  and f.message_id = any (@message_ids::uuid[]);

-- name: ForwardGone :one
-- Whether what the message carries of another one is gone with it, as in ListForwards. No row: it forwards nothing.
select (f.cleared_at is not null
        or (f.original_id is not null and not exists (
            select 1
            from messages o
            join conversations c on c.space_id = o.space_id and c.id = o.conversation_id and c.deleted_at is null
            left join message_forwards b on b.space_id = o.space_id and b.message_id = o.id
            where o.space_id = f.space_id and o.id = f.original_id and o.deleted_at is null
              and (f.author_id is not null or b.cleared_at is null))))::boolean as gone
from message_forwards f
where f.space_id = @space_id
  and f.message_id = @message_id;

-- name: ForwardExpired :one
-- For a message whose copy of another one is gone (ForwardGone): whether retention took the original (3.35). Its
-- conversation is still there then, and the original is not, or is a placeholder retention has left.
select (f.expired
        or (f.cleared_at is null
            and exists (select 1
                        from conversations c
                        where c.space_id = f.space_id and c.id = f.original_conversation_id and c.deleted_at is null)
            and not exists (select 1
                            from messages o
                            where o.space_id = f.space_id and o.id = f.original_id and o.expired_at is null)))::boolean as expired
from message_forwards f
where f.space_id = @space_id
  and f.message_id = @message_id;

-- name: HoldOriginals :many
-- What is about to be forwarded stays as it is until the transaction ends: whoever deletes it then finds the copy. In
-- the order of the IDs, in which every transaction locks messages.
select *
from messages
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for share;

-- name: DeleteForward :exec
delete from message_forwards
where space_id = @space_id
  and message_id = @message_id;

-- name: ListForwardsOf :many
-- The messages that carry a copy of this one, after a given one. from_elsewhere takes only those that carry what this
-- message itself brought from another Space, for when that is gone and the message is not.
select message_id
from message_forwards
where space_id = @space_id
  and original_id = @original_id::uuid
  and cleared_at is null
  and message_id > @after
  and (not @from_elsewhere::boolean or author_id is null)
order by message_id
limit @max_rows;

-- name: ListForwardsFrom :many
-- The messages that carry a copy of one of this conversation.
select message_id
from message_forwards
where space_id = @space_id
  and original_conversation_id = @conversation_id::uuid
  and cleared_at is null
  and message_id > @after
order by message_id
limit @max_rows;

-- name: ForwardsLeftBehind :many
select f.space_id::uuid as space_id, f.message_id::uuid as message_id
from nacho_forwards_left_behind(@max_rows) f;

-- name: ForwardedFilesWaiting :many
select f.space_id::uuid as space_id, f.message_id::uuid as message_id
from nacho_forwarded_files_waiting(@created_before, @max_rows) f;

-- name: LockForwardingMessages :many
-- The messages that carry a copy, for clearing it.
select *
from messages
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for no key update;

-- name: ClearForward :execrows
-- The original is gone, and with it what the copy says. Who wrote it and when stays. The caller holds the message.
-- expired notes that retention took the original (ForwardExpired).
update message_forwards f
set body        = '',
    label_name  = null,
    label_emoji = null,
    via         = null,
    withheld    = '[]',
    cleared_at  = now(),
    expired     = exists (select 1
                          from conversations c
                          where c.space_id = f.space_id and c.id = f.original_conversation_id and c.deleted_at is null)
                  and not exists (select 1
                                  from messages o
                                  where o.space_id = f.space_id and o.id = f.original_id and o.expired_at is null)
where f.space_id = @space_id
  and f.message_id = @message_id
  and f.cleared_at is null;

-- name: ListForwardsNaming :many
-- The messages whose copy names this account of another Space, for its deletion.
select message_id
from message_forwards
where space_id = @space_id
  and author_account_id = @account_id::uuid
order by message_id
limit @max_rows;

-- name: ForgetForwardAuthor :exec
update message_forwards
set author_name       = '',
    author_account_id = null
where space_id = @space_id
  and message_id = @message_id
  and author_account_id is not null;

-- name: CopyCustomEmojiUses :exec
-- The copy of a text keeps the emoji the original shows, also one that was removed since.
insert into custom_emoji_uses (space_id, emoji_id, message_id)
select u.space_id, u.emoji_id, @message_id::uuid
from custom_emoji_uses u
where u.space_id = @space_id
  and u.message_id = @original_id
  and u.emoji_id = any (@ids::uuid[])
on conflict do nothing;

-- name: CreateForwardedFile :exec
-- A file of a message that is being forwarded, as a file of the message that forwards it. Its object is copied after
-- the commit (ForwardFilesWorker); until then the file waits like an upload, which nobody can fetch.
insert into files (space_id, id, conversation_id, uploader_id, name, size, media_type, object_key, status, unscanned,
                   width, height, thumbnail_size, duration_ms, video_width, video_height, original_id, message_id, position)
values (@space_id, @id, @conversation_id, @uploader_id, @name, @size, @media_type, @object_key, 'uploading', @unscanned,
        sqlc.narg('width'), sqlc.narg('height'), sqlc.narg('thumbnail_size'), sqlc.narg('duration_ms'), sqlc.narg('video_width'),
        sqlc.narg('video_height'), @original_id, @message_id, @position);

-- name: ListForwardedFilesToCopy :many
-- The files of a message that forwards another one whose objects are not there yet, each with the file it is a copy of.
-- That one may be deleted by now: its object stays for a while. original_key is null if it is gone for good.
select f.id, f.name, f.object_key, o.object_key as original_key, o.thumbnail_key, o.width, o.height, o.thumbnail_width,
       o.thumbnail_height, o.thumbnail_size
from files f
left join files o on o.space_id = f.space_id and o.id = f.original_id
where f.space_id = @space_id
  and f.message_id = @message_id::uuid
  and f.status = 'uploading'
  and f.original_id is not null
  and f.deleted_at is null
order by f.id;

-- name: ReleaseForwardedFile :one
-- The object is in place, and with it the thumbnail, if the original has one.
update files
set status           = 'released',
    width            = sqlc.narg('width'),
    height           = sqlc.narg('height'),
    thumbnail_key    = sqlc.narg('thumbnail_key'),
    thumbnail_width  = sqlc.narg('thumbnail_width'),
    thumbnail_height = sqlc.narg('thumbnail_height'),
    thumbnail_size   = sqlc.narg('thumbnail_size')
where space_id = @space_id
  and id = @id
  and status = 'uploading'
  and deleted_at is null
returning *;

-- name: WithholdForwardedFile :exec
-- A file whose object could not be copied is named without content, like one that was not cleared.
update message_forwards
set withheld = withheld || jsonb_build_array(jsonb_build_object('name', @name::text, 'reason', @reason::text))
where space_id = @space_id
  and message_id = @message_id
  and cleared_at is null;

-- name: SetForwardWithheld :exec
-- The files the copy names without having them, as the message of the other Space of a shared channel names them now.
update message_forwards
set withheld = @withheld
where space_id = @space_id
  and message_id = @message_id
  and cleared_at is null;
