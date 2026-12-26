-- name: LineUpForSaving :exec
-- Puts the changes a member makes to what they have saved in a row, so that two at once do not exceed the limit together
-- and the same message is saved once. The lock belongs to nothing else and ends with the transaction.
select pg_advisory_xact_lock(hashtextextended('nacho.saved:' || @member::text, 0));

-- name: HoldMembership :one
-- The membership of an active member, held with for share: whoever is removing the member right now locks it with for no
-- key update and takes along what the member has (ForgetMember). Either the removal comes first and is seen here, or it
-- waits and also deletes what this transaction creates.
select id
from memberships
where space_id = @space_id
  and id = @id
  and status = 'active'
for share;

-- name: CountSavedMessagesOfMember :one
select count(*)
from saved_messages
where space_id = @space_id
  and member_id = @member_id;

-- name: CreateSavedMessage :one
insert into saved_messages (space_id, member_id, message_id, conversation_id, remind_at, job_id)
values (@space_id, @member_id, @message_id, @conversation_id, sqlc.narg('remind_at'), sqlc.narg('job_id'))
returning *;

-- name: GetSavedMessage :one
select *
from saved_messages
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id;

-- name: LockSavedMessage :one
-- For a change by the member and for the job that reminds them.
select *
from saved_messages
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id
for update;

-- name: ListSavedMessages :many
-- What the member has saved, the latest first; before_at and before_id are the last entry of the previous page. due
-- lists only the entries whose reminder is due, or only the others. An entry goes with the access to its message; the
-- joins make sure of it where a pod of the previous release, which knows no entries, took the access away.
select sqlc.embed(sv), sqlc.embed(m)
from saved_messages sv
join messages m on m.space_id = sv.space_id and m.id = sv.message_id and m.deleted_at is null
join conversations c on c.space_id = sv.space_id and c.id = sv.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = sv.space_id and cm.conversation_id = sv.conversation_id and cm.member_id = sv.member_id
where sv.space_id = @space_id
  and sv.member_id = @member_id
  and (sv.saved_at, sv.message_id) < (@before_at::timestamptz, @before_id::uuid)
  and (sqlc.narg('due')::boolean is null
       or (sv.remind_at is not null and (sv.job_id is null or sv.remind_at <= @at_time::timestamptz)) = sqlc.narg('due')::boolean)
order by sv.saved_at desc, sv.message_id desc
limit @max_rows;

-- name: ListSavedMessageMarks :many
-- All entries of the member without their messages, under the same conditions as ListSavedMessages.
select sv.*
from saved_messages sv
join messages m on m.space_id = sv.space_id and m.id = sv.message_id and m.deleted_at is null
join conversations c on c.space_id = sv.space_id and c.id = sv.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = sv.space_id and cm.conversation_id = sv.conversation_id and cm.member_id = sv.member_id
where sv.space_id = @space_id
  and sv.member_id = @member_id
order by sv.saved_at desc, sv.message_id desc
limit @max_rows;

-- name: SetSavedMessageReminder :one
-- A new time with the job that reminds then, or neither.
update saved_messages
set remind_at = sqlc.narg('remind_at'),
    job_id    = sqlc.narg('job_id'),
    version   = version + 1
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id
returning *;

-- name: SettleSavedMessageReminder :exec
-- The job has reminded the member: the entry names none any more and counts as due. The version stays, as the member
-- has changed nothing.
update saved_messages
set job_id = null
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id;

-- name: DeleteSavedMessage :exec
delete from saved_messages
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id;

-- name: DeleteSavedMessagesOfMessage :many
-- A deleted message takes along the entries of everybody who saved it.
delete from saved_messages d
where d.space_id = @space_id
  and d.message_id = @message_id
  and d.member_id in (select l.member_id
                      from saved_messages l
                      where l.space_id = @space_id
                        and l.message_id = @message_id
                      order by l.member_id
                      for update)
returning d.*;

-- name: DeleteSavedMessagesOfMemberIn :many
-- Whoever leaves a conversation can no longer read what they saved from it.
delete from saved_messages d
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.message_id in (select l.message_id
                       from saved_messages l
                       where l.space_id = @space_id
                         and l.member_id = @member_id
                         and l.conversation_id = @conversation_id
                       order by l.message_id
                       for update)
returning d.*;

-- name: DeleteSavedMessagesOfMember :many
-- Whoever leaves the Space or is removed from it.
delete from saved_messages d
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.message_id in (select l.message_id
                       from saved_messages l
                       where l.space_id = @space_id
                         and l.member_id = @member_id
                       order by l.message_id
                       for update)
returning d.*;

-- name: DeleteSavedMessagesOfConversation :many
-- A deleted channel takes along what everybody saved from it.
delete from saved_messages d
where d.space_id = @space_id
  and (d.member_id, d.message_id) in (select l.member_id, l.message_id
                                      from saved_messages l
                                      where l.space_id = @space_id
                                        and l.conversation_id = @conversation_id
                                      order by l.member_id, l.message_id
                                      for update)
returning d.*;

-- name: GetReminderRecipient :one
-- Whom the reminder of an entry goes to, through which channels, and when they are quiet: nobody if the member is not
-- active any more or their account is being deleted.
select a.id as account_id, a.notify_push, a.notify_email, a.quiet, a.time_zone,
       exists (select 1 from push_subscriptions p where p.account_id = a.id) as has_push
from memberships m
join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = @member_id
  and m.status = 'active'
  and a.deleted_at is null;

-- name: ListDueReminders :many
-- The entries of a member whose reminder is due and has not come, the oldest first: those that wait for the end of a
-- quiet time of the account, and those whose job has ended without reminding, which only the queue can tell apart. The
-- clock is the one by which the queue starts the job of an entry: one whose job has begun to wait is always among them.
select sv.job_id::bigint as job_id, sqlc.embed(m)
from saved_messages sv
join messages m on m.space_id = sv.space_id and m.id = sv.message_id
where sv.space_id = @space_id
  and sv.member_id = @member_id
  and sv.job_id is not null
  and sv.remind_at <= now()
order by sv.remind_at, sv.message_id;

-- name: AddReminderNotification :one
-- The reminder of a saved message, beside what the member was notified about when the message came: it stands whether or
-- not they have read the message and muted the conversation. Nothing for whoever no longer belongs to the conversation.
-- quiet_ended is when the last quiet time of the account ended: the reminder comes after it even where the clocks of the
-- pods differ a little, because clients leave out what came before (public/sw.js).
insert into notifications (space_id, member_id, message_id, conversation_id, kind, reminder, thread_root_id, seq, mail_pending, created_at)
select cm.space_id, cm.member_id, @message_id, cm.conversation_id, 'reminder', true, sqlc.narg('thread_root_id'), @seq, @mail_pending,
       greatest(now(), sqlc.narg('quiet_ended')::timestamptz + interval '1 millisecond')
from conversation_members cm
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id = @member_id
on conflict do nothing
returning created_at;

-- name: GetReminderNotification :one
-- GetNotification for the reminder. The kind is said here: a pod of the previous release that knows no reminders can have
-- written another one into the row (SettleNotificationsAfterEdit).
select 'reminder'::text as kind, conversation_id, thread_root_id, seq, created_at, ''::text as keyword
from notifications
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id
  and reminder;

-- name: DeleteReminderNotification :exec
-- A new time, no reminder any more, or no entry: what the member was reminded of before is settled.
delete from notifications
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id
  and reminder;

-- name: ListOwnSavedMessagesForExport :many
-- One page of what @member_id saved in the conversations @conversation_ids that are not deleted.
select sv.message_id, sv.conversation_id, sv.saved_at, sv.remind_at
from saved_messages sv
join messages m on m.space_id = sv.space_id and m.id = sv.message_id
where sv.space_id = @space_id
  and sv.member_id = @member_id
  and sv.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and sv.message_id > @after_message
order by sv.message_id
limit @max_rows;
