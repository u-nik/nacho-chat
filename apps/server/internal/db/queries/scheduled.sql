-- name: CreateScheduledMessage :one
insert into scheduled_messages (space_id, id, conversation_id, thread_root_id, author_id, client_id, body, send_at, job_id, via,
                                also_in_conversation, priority, acknowledgement_requested)
values (@space_id, @id, @conversation_id, @thread_root_id, @author_id, @client_id, @body, @send_at, @job_id, sqlc.narg('via'),
        @also_in_conversation, sqlc.narg('priority'), @acknowledgement_requested)
returning *;

-- name: GetScheduledMessageByClientID :one
select *
from scheduled_messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and author_id = @author_id
  and client_id = @client_id;

-- name: CountScheduledMessagesOfMember :one
select count(*)
from scheduled_messages
where space_id = @space_id
  and author_id = @author_id;

-- name: GetScheduledMessage :one
-- One of the member's own: the rows of others are as good as not there.
select *
from scheduled_messages
where space_id = @space_id
  and id = @id
  and author_id = @author_id;

-- name: LockScheduledMessage :one
-- For a change by its author and for the job that sends it; the job locks the conversation first, like sending.
select *
from scheduled_messages
where space_id = @space_id
  and id = @id
for update;

-- name: ListScheduledMessagesOfMember :many
-- The member's scheduled messages, the next one due first; after_at and after_id are the last entry of the previous
-- page.
select *
from scheduled_messages
where space_id = @space_id
  and author_id = @author_id
  and (send_at, id) > (@after_at::timestamptz, @after_id::uuid)
order by send_at, id
limit @max_rows;

-- name: UpdateScheduledMessage :one
-- A new time makes a failed message pending again and hands it to a new job; without one, the state stays.
update scheduled_messages
set body     = @body,
    send_at  = coalesce(sqlc.narg(send_at)::timestamptz, send_at),
    job_id   = coalesce(sqlc.narg(job_id)::bigint, job_id),
    state    = case when sqlc.narg(send_at)::timestamptz is null then state else 'pending' end,
    failure  = case when sqlc.narg(send_at)::timestamptz is null then failure end,
    version  = version + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: FailScheduledMessage :one
update scheduled_messages
set state   = 'failed',
    failure = @failure,
    version = version + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: DeleteScheduledMessage :exec
delete from scheduled_messages
where space_id = @space_id
  and id = @id;

-- name: DeleteScheduledMessagesOfMember :exec
-- Whoever leaves the Space or is removed from it takes nothing along that would still be sent.
delete from scheduled_messages
where space_id = @space_id
  and author_id = @author_id;

-- name: DeleteScheduledMessagesOfConversation :many
-- A deleted channel takes what was to be sent there along; the authors are told.
delete from scheduled_messages d
where d.space_id = @space_id
  and d.id in (select l.id
               from scheduled_messages l
               where l.space_id = @space_id
                 and l.conversation_id = @conversation_id
               order by l.id
               for update)
returning d.author_id;

-- name: ClaimFilesForScheduledMessage :many
-- The files of a scheduled message, in the order of file_ids, under the same conditions as AttachFiles: what the
-- member uploaded and confirmed for this conversation, attached to nothing, and not blocked.
update files d
set scheduled_message_id = @scheduled_message_id,
    position             = array_position(@file_ids::uuid[], d.id)
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               where f.space_id = @space_id
                 and f.id = any (@file_ids::uuid[])
                 and f.conversation_id = @conversation_id
                 and f.uploader_id = @uploader_id
                 and f.message_id is null
                 and f.scheduled_message_id is null
                 and f.status in ('scanning', 'released')
                 and f.deleted_at is null
               order by f.id
               for no key update)
returning *;

-- name: ListFilesOfScheduledMessages :many
select *
from files
where space_id = @space_id
  and scheduled_message_id = any (@scheduled_message_ids::uuid[])
  and deleted_at is null
order by scheduled_message_id, position;

-- name: MarkFilesOfScheduledMessageDeleted :exec
update files d
set deleted_at = now()
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               where f.space_id = @space_id
                 and f.scheduled_message_id = @scheduled_message_id
                 and f.deleted_at is null
               order by f.id
               for no key update);

-- name: MarkFilesOfMembersScheduledMessagesDeleted :exec
update files d
set deleted_at = now()
where d.space_id = @space_id
  and d.id in (select f.id
               from files f
               join scheduled_messages s on s.space_id = f.space_id and s.id = f.scheduled_message_id
               where f.space_id = @space_id
                 and s.author_id = @author_id
                 and f.deleted_at is null
               order by f.id
               for no key update of f);

-- name: LockScheduledQuota :exec
-- Puts the scheduling of one member in a row, so that two at once do not exceed the limit together and the same
-- client id is stored once. The lock belongs to nothing else and ends with the transaction.
select pg_advisory_xact_lock(hashtextextended('nacho.scheduled:' || @member::text, 0));

-- name: LockScheduledMessagesOfMember :many
-- Before their files: a scheduled message is locked before its files, as when it is sent.
select id
from scheduled_messages
where space_id = @space_id
  and author_id = @author_id
order by id
for update;

-- name: IsAccountLive :one
-- Whether the account exists and is not being deleted: its memberships last until account_delete takes them, and
-- until then nothing may be sent in its name.
select exists (select 1 from accounts where id = @id and deleted_at is null);
