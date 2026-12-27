-- name: LockDraftQuota :exec
-- Puts the saving of one member's drafts in a row, so that two at once do not exceed the limit together and a place
-- gets one draft. The lock belongs to nothing else and ends with the transaction.
select pg_advisory_xact_lock(hashtextextended('nacho.drafts:' || @member::text, 0));

-- name: LockDraft :one
-- The member's draft of a conversation, or with thread_root_id of a thread in it. There is one at the most.
select *
from drafts
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id
  and thread_root_id is not distinct from sqlc.narg(thread_root_id)::uuid
for update;

-- name: CountDraftsOfMember :one
select count(*)
from drafts
where space_id = @space_id
  and member_id = @member_id;

-- name: CreateDraft :one
insert into drafts (space_id, id, member_id, conversation_id, thread_root_id, text, mentions, file_count, version, changed_at)
values (@space_id, @id, @member_id, @conversation_id, @thread_root_id, @text, @mentions, @file_count, @version, @changed_at)
returning *;

-- name: UpdateDraft :one
-- A change that says which state it goes on from may carry an earlier time than that state: the clocks of two devices,
-- and how long each request took, differ a little. The time of the draft never goes back for it.
update drafts
set text       = @text,
    mentions   = @mentions,
    file_count = @file_count,
    version    = @version,
    changed_at = greatest(changed_at, @changed_at)
where space_id = @space_id
  and id = @id
returning *;

-- name: DeleteDraft :exec
delete from drafts
where space_id = @space_id
  and id = @id;

-- name: ListDraftsOfMember :many
-- The member's drafts in the order they were begun, which no change moves; after is the last one of the previous page.
select *
from drafts
where space_id = @space_id
  and member_id = @member_id
  and id > @after
order by id
limit @max_rows;

-- name: DeleteDraftsOfMember :exec
-- Whoever leaves the Space or is removed from it leaves no draft behind, those in direct messages included, whose
-- members they stay.
delete from drafts d
where d.space_id = @space_id
  and d.id in (select l.id
               from drafts l
               where l.space_id = @space_id
                 and l.member_id = @member_id
               order by l.id
               for update);

-- name: DeleteDraftsOfConversation :many
-- A deleted channel takes along what was begun in it; the authors are told.
delete from drafts d
where d.space_id = @space_id
  and d.id in (select l.id
               from drafts l
               where l.space_id = @space_id
                 and l.conversation_id = @conversation_id
               order by l.id
               for update)
returning d.member_id, d.thread_root_id;

-- name: DeleteDraftsOfThreads :many
-- What was begun as a reply goes with the message its thread begins with; the authors are told. The caller holds the
-- conversation, as whoever saves a draft does, so that none comes after it.
delete from drafts d
where d.space_id = @space_id
  and d.id in (select l.id
               from drafts l
               where l.space_id = @space_id
                 and l.thread_root_id = any (@root_ids::uuid[])
               order by l.id
               for update)
returning d.member_id, d.conversation_id, d.thread_root_id;
