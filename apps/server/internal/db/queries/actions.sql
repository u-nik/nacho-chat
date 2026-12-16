-- name: CreateMessageActions :exec
insert into message_actions (space_id, message_id, buttons, choosers, expires_at, job_id)
values (@space_id, @message_id, @buttons, sqlc.narg('choosers')::uuid[], @expires_at, @job_id);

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

-- name: EndMessageActions :execrows
-- The buttons expire or close, if nobody has chosen yet. The caller holds the lock of the message.
update message_actions
set state  = @state,
    job_id = null
where space_id = @space_id
  and message_id = @message_id
  and state = 'open';

-- name: DeleteMessageActions :exec
-- A deleted message takes its open buttons with it. The caller holds the lock of the message.
delete from message_actions
where space_id = @space_id
  and message_id = @message_id;

-- name: StripMessageActions :exec
-- A deleted message keeps of buttons that are no longer open only what they came to: which button was chosen, by whom
-- and when, and their state, for a run that has not taken it yet. Their labels go with the text. The caller holds the
-- lock of the message.
update message_actions
set buttons = (select coalesce(jsonb_agg(button - 'label' order by position), '[]'::jsonb)
               from jsonb_array_elements(buttons) with ordinality as listed(button, position)),
    job_id  = null
where space_id = @space_id
  and message_id = @message_id;

-- name: ListActionsForExport :many
-- The buttons of the messages @message_ids, for the export.
select message_id, buttons, choosers, state, button_id, chosen_by, chosen_at, expires_at
from message_actions
where space_id = @space_id
  and message_id = any (@message_ids::uuid[]);

-- name: ListOwnChoicesForExport :many
-- One page of the buttons @member_id chose, on messages of @conversation_ids, by time; after_at and after_message are
-- the last entry of the previous page. A deleted message keeps the choice without the labels.
select a.message_id, m.conversation_id, a.button_id, a.buttons, a.chosen_at::timestamptz as chosen_at
from message_actions a
join messages m on m.space_id = a.space_id and m.id = a.message_id
where a.space_id = @space_id
  and a.chosen_by = @member_id
  and m.conversation_id = any (@conversation_ids::uuid[])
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
