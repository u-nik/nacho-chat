-- name: CreateMessageActions :exec
insert into message_actions (space_id, message_id, buttons, choosers, expires_at, job_id, form)
values (@space_id, @message_id, @buttons, sqlc.narg('choosers')::uuid[], @expires_at, @job_id, sqlc.narg('form'));

-- name: ListMessageActions :many
-- The buttons of the messages @message_ids, for showing them.
select *
from message_actions
where space_id = @space_id
  and message_id = any (@message_ids::uuid[]);

-- name: GetMessageActions :one
-- The buttons of one message. Whoever changes them holds the lock of the message.
select *
from message_actions
where space_id = @space_id
  and message_id = @message_id;

-- name: LockMessageByID :one
-- A message for a change of its buttons by a job, which knows the message and not its conversation: the job locks the
-- message alone, as a reaction does.
select *
from messages
where space_id = @space_id
  and id = @id
for update;

-- name: DecideMessageActions :execrows
-- The first choice decides. The caller holds the lock of the message.
update message_actions
set state     = 'decided',
    button_id = @button_id,
    chosen_by = @chosen_by,
    chosen_at = now(),
    job_id    = null
where space_id = @space_id
  and message_id = @message_id
  and state = 'open';

-- name: SubmitMessageForm :execrows
-- The first form sent decides, with its answers, which the run that waits takes. The caller holds the lock of the
-- message.
update message_actions
set state     = 'decided',
    button_id = @button_id,
    chosen_by = @chosen_by,
    chosen_at = now(),
    answers   = @answers,
    job_id    = null
where space_id = @space_id
  and message_id = @message_id
  and state = 'open'
  and form is not null;

-- name: LockFormAnswers :one
-- The answers of a form that was sent, for the run that waits for them, which keeps them as its variables from then on
-- (ClearFormAnswers). Its row only, without the lock of the message: whatever changes the buttons waits for this
-- transaction, and none of them holds a workflow or a run before the row (a cancellation that clears the answers
-- locks its run only after it).
select answers
from message_actions
where space_id = @space_id
  and message_id = @message_id
  and answers is not null
for no key update;

-- name: ClearFormAnswers :exec
update message_actions
set answers = null
where space_id = @space_id
  and message_id = @message_id;

-- name: EndMessageActions :execrows
-- The buttons expire or close, if nobody has chosen yet. The caller holds the lock of the message.
update message_actions
set state  = @state,
    job_id = null
where space_id = @space_id
  and message_id = @message_id
  and state = 'open';

-- name: DeleteMessageActions :one
-- A deleted message takes its buttons with it; returns what they were, for the job that tells whoever waited.
delete from message_actions
where space_id = @space_id
  and message_id = @message_id
returning state, job_id;

-- name: ListActionsForExport :many
-- The buttons of the messages @message_ids, for the export: whether they open a form, never the form or its answers.
select message_id, buttons, choosers, state, button_id, chosen_by, chosen_at, expires_at, (form is not null)::boolean as is_form
from message_actions
where space_id = @space_id
  and message_id = any (@message_ids::uuid[]);

-- name: ListOwnChoicesForExport :many
-- One page of the buttons @member_id chose, on messages of @conversation_ids that are not deleted, by time, with the
-- answers of a form sent that no run has taken yet; after_at and after_message are the last entry of the previous page.
select a.message_id, m.conversation_id, a.button_id, a.buttons, a.chosen_at::timestamptz as chosen_at, a.form, a.answers
from message_actions a
join messages m on m.space_id = a.space_id and m.id = a.message_id
where a.space_id = @space_id
  and a.chosen_by = @member_id
  and m.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and (a.chosen_at, a.message_id) > (@after_at::timestamptz, @after_message::uuid)
order by a.chosen_at, a.message_id
limit @max_rows;

-- name: HoldMessageByID :exec
-- Holds a message whose buttons a run is about to wait for, before the run is locked: a choice, the expiry or the
-- deletion, which lock it for update, wait until the run waits, and then find it waiting.
select id
from messages
where space_id = @space_id
  and id = @id
for key share;
