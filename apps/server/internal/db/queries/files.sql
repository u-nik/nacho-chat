-- name: LockFileQuota :exec
-- Serializes the registration of files of a Space, so that two concurrent registrations do not exceed the
-- quota, or what the Space may occupy, together. The lock belongs to nothing else and ends with the transaction.
select pg_advisory_xact_lock(hashtextextended('nacho.files:' || @space::text, 0));

-- name: SumFileSizes :one
-- What the files of the Space take up. used counts toward the quota: every file that is not deleted; one that is
-- registered but not uploaded for one hour, since its upload can still be running that long. kept is what lies in the
-- object storage besides: deleted files until the cleanup removes them, and registrations that lapsed or were
-- withdrawn, unless the cleanup has found that nothing arrived. occupied is all of it, with the thumbnails. The two
-- times say when the first and the last of what is kept was withdrawn, or will be if nobody has yet; without any, they
-- mean nothing.
select coalesce(sum(f.size) filter (where f.in_use), 0)::bigint as used,
       coalesce(sum(f.size + f.thumbnail_size) filter (where not f.in_use), 0)::bigint as kept,
       coalesce(sum(f.size + f.thumbnail_size), 0)::bigint as occupied,
       coalesce(min(f.withdrawn_at) filter (where not f.in_use), to_timestamp(0))::timestamptz as first_withdrawn_at,
       coalesce(max(f.withdrawn_at) filter (where not f.in_use), to_timestamp(0))::timestamptz as last_withdrawn_at
from (select size,
             coalesce(thumbnail_size, 0) as thumbnail_size,
             deleted_at is null and (status <> 'uploading' or created_at > @uploading_since) as in_use,
             coalesce(deleted_at, created_at + make_interval(secs => @unsent_seconds::float8)) as withdrawn_at
      from files
      where space_id = @space_id
        and arrived is not false) f;

-- name: NthNewestUploadSince :one
-- When the member registered its n-th newest file since since (skip = n - 1), including withdrawn and blocked
-- ones: otherwise the hourly limit would open up again with every withdrawal. If it has registered fewer since
-- then, there is no row. The index files_uploader_idx already returns the files in this order.
select created_at
from files
where space_id = @space_id
  and uploader_id = @uploader_id
  and created_at > @since
order by created_at desc
offset @skip limit 1;

-- name: CreateFile :one
insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key)
values (@space_id, @id, @conversation_id, @uploader_id, @name, @size, @object_key)
returning *;

-- name: GetFile :one
select *
from files
where space_id = @space_id
  and id = @id
  and deleted_at is null;

-- name: MarkFileUploaded :one
-- The upload is confirmed: the file waits for its scan. A registration that no longer counts toward the quota
-- (SumFileSizes) has lapsed and can no longer be confirmed.
update files
set status     = 'scanning',
    media_type = @media_type
where space_id = @space_id
  and id = @id
  and status = 'uploading'
  and created_at > @uploading_since
  and deleted_at is null
returning *;

-- name: ReleaseFile :one
update files
set status    = 'released',
    unscanned = @unscanned
where space_id = @space_id
  and id = @id
  and status = 'scanning'
  and deleted_at is null
returning *;

-- name: BlockFile :one
-- The virus scan found malware: the file can no longer be retrieved by anyone. Like every other object, its
-- object only goes 30 days after the file is deleted.
update files
set status = 'blocked'
where space_id = @space_id
  and id = @id
  and status = 'scanning'
  and deleted_at is null
returning *;

-- name: ReserveThumbnail :exec
-- What the thumbnail of a file is about to take up, noted before it is stored.
update files
set thumbnail_size = @thumbnail_size::bigint
where space_id = @space_id
  and id = @id
  and thumbnail_key is null;

-- name: SetFileImage :one
-- What the thumbnail job read from the image and made of it; once per file. Also on a file that was deleted
-- during the job: its thumbnail is then already in object storage, and the cleanup only finds it through this
-- row.
update files
set width            = @width,
    height           = @height,
    thumbnail_key    = @thumbnail_key,
    thumbnail_width  = @thumbnail_width,
    thumbnail_height = @thumbnail_height,
    thumbnail_size   = @thumbnail_size
where space_id = @space_id
  and id = @id
  and thumbnail_key is null
returning *;

-- name: AttachFiles :many
-- Attaches files to a message, in the order of file_ids. Only what the member itself uploaded and confirmed
-- for this conversation counts, what is not yet attached to any message and in which the virus scan found
-- nothing, even if a tab missed the event for it. A file that waits with a scheduled message goes only with
-- that message (scheduled_message_id), and a message sent now takes none of those.
update files d
set message_id = @message_id,
    position   = array_position(@file_ids::uuid[], d.id)
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               where f.space_id = @space_id
                 and f.id = any (@file_ids::uuid[])
                 and f.conversation_id = @conversation_id
                 and f.uploader_id = @uploader_id
                 and f.message_id is null
                 and f.scheduled_message_id is not distinct from sqlc.narg(scheduled_message_id)::uuid
                 and f.status in ('scanning', 'released')
                 and f.deleted_at is null
               order by f.id
               for no key update)
returning *;

-- name: ListAttachments :many
select *
from files
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
  and deleted_at is null
order by message_id, position;

-- name: ListFilesOfConversation :many
-- One page of the files on the messages and replies of a conversation, the newest message first and the files of one
-- message in the order they were attached: files_conversation_sent_idx has them so. Only cleared files that nobody
-- deleted. before_message and after_position are the last entry of the previous page. images picks images, by what the
-- server recognized at the start of the file, or everything else. search is a part of the name, without regard to case
-- and to how an accented letter is put together: macOS hands over names with the accent as a character of its own.
select sqlc.embed(f), m.author_id, m.thread_root_id, m.created_at as sent_at
from files f
join messages m on m.space_id = f.space_id and m.id = f.message_id
where f.space_id = @space_id
  and f.conversation_id = @conversation_id
  and f.message_id is not null
  and f.status = 'released'
  and f.deleted_at is null
  and m.deleted_at is null
  and f.message_id <= @before_message::uuid
  and (f.message_id < @before_message::uuid or f.position > @after_position::integer)
  and (sqlc.narg(images)::boolean is null or (f.media_type like 'image/%') = sqlc.narg(images)::boolean)
  and (@search::text = ''
       or position(lower(normalize(sqlc.arg(search)::text, NFC) collate "pg_c_utf8")
                   in lower(normalize(f.name, NFC) collate "pg_c_utf8")) > 0)
order by f.message_id desc, f.position
limit @max_rows;

-- name: CountAttachments :one
select count(*)
from files
where space_id = @space_id
  and message_id = @message_id
  and deleted_at is null;

-- name: MarkFileDeleted :execrows
-- Withdraws a file that is not attached to any message yet. One that waits with a scheduled message goes with it.
update files
set deleted_at = now()
where space_id = @space_id
  and id = @id
  and uploader_id = @uploader_id
  and message_id is null
  and scheduled_message_id is null
  and deleted_at is null;

-- name: MarkAttachedFileDeleted :execrows
-- Removes one file from the message it is attached to; the message keeps the others. The caller holds the lock
-- of the message.
update files
set deleted_at = now()
where space_id = @space_id
  and id = @id
  and message_id = @message_id
  and deleted_at is null;

-- name: MarkFilesOfMessageDeleted :exec
update files d
set deleted_at = now()
where d.space_id = @space_id
  and d.id in (select l.id
               from files l
               where l.space_id = @space_id
                 and l.message_id = @message_id
                 and l.deleted_at is null
               order by l.id
               for no key update);

-- name: MarkFilesOfMessagesDeleted :exec
-- The files of messages that are about to go for good with their channel or their Space.
update files d
set deleted_at = now()
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               where f.space_id = @space_id
                 and f.message_id = any (@message_ids::uuid[])
                 and f.deleted_at is null
               order by f.id
               for no key update);

-- name: MarkFilesOfConversationDeleted :exec
-- What is left of the files of a deleted channel once its messages are gone, before it is removed for good: those that
-- were uploaded and not sent.
update files d
set deleted_at = now()
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               where f.space_id = @space_id
                 and f.conversation_id = @conversation_id
                 and f.deleted_at is null
                 and exists (select
                             from conversations c
                             where c.space_id = f.space_id and c.id = f.conversation_id and c.deleted_at is not null)
               order by f.id
               for no key update);

-- name: AbandonFiles :one
select nacho_abandon_files(@created_before, @max_rows);

-- name: SpacesWithFilesToRemove :many
select nacho_spaces_with_files_to_remove(@deleted_before, @max_rows)::uuid as id;

-- name: ListFilesToRemove :many
select id, object_key, media_type, thumbnail_key
from files
where space_id = @space_id
  and deleted_at < @deleted_before
order by deleted_at
limit @max_rows;

-- name: RemoveFiles :execrows
delete from files d
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               where f.space_id = @space_id and f.id = any (@ids::uuid[]) and f.deleted_at is not null
               order by f.id
               for update);

-- name: FilesWaitingForScan :many
select w.space_id::uuid as space_id, w.id::uuid as id, w.created_at::timestamptz as created_at
from nacho_files_waiting_for_scan(@created_before, @after_created, @after_id, @max_rows) w;

-- name: LapsedUploads :many
select u.space_id::uuid as space_id, u.id::uuid as id, u.created_at::timestamptz as created_at, u.object_key::text as object_key
from nacho_lapsed_uploads(@created_before, @after_created, @after_id, @max_rows) u;

-- name: NoteArrival :exec
-- What the cleanup found of registrations nobody can confirm any more: whether their content lies in the object
-- storage. A row held by somebody else, such as the purge of its channel, waits for the next run, which finds the same.
update files u
set arrived = @arrived::boolean
where u.space_id = @space_id
  and u.id in (select f.id
               from files f
               where f.space_id = @space_id and f.id = any (@ids::uuid[]) and f.status = 'uploading'
               order by f.id
               for update skip locked);
