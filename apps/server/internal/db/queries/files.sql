-- name: LockFileQuota :exec
-- Serializes the registration of files of a Space, so that two concurrent registrations do not exceed the
-- quota together. The lock belongs to nothing else and ends with the transaction.
select pg_advisory_xact_lock(hashtextextended('nacho.files:' || @space::text, 0));

-- name: SumFileSizes :one
-- What the files of the Space take up. A file that is registered but not uploaded counts for one hour: its
-- upload can still be running that long.
select coalesce(sum(size), 0)::bigint as total
from files
where space_id = @space_id
  and deleted_at is null
  and (status <> 'uploading' or created_at > @uploading_since);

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

-- name: SetFileImage :one
-- What the thumbnail job read from the image and made of it; once per file. Also on a file that was deleted
-- during the job: its thumbnail is then already in object storage, and the cleanup only finds it through this
-- row.
update files
set width            = @width,
    height           = @height,
    thumbnail_key    = @thumbnail_key,
    thumbnail_width  = @thumbnail_width,
    thumbnail_height = @thumbnail_height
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

-- name: MarkFilesOfConversationDeleted :exec
-- The files of a deleted channel, before it is removed for good.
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
