-- name: CountWorkflows :one
-- The workflows of the Space that are not removed. The caller holds the lock of the Space.
select count(*)
from workflows
where space_id = @space_id
  and removed_at is null;

-- name: CreateWorkflow :exec
insert into workflows (space_id, id, name, description, emoji, time_zone, member_id, trigger, steps, mention_channel,
                       created_by)
values (@space_id, @id, @name, @description, @emoji, @time_zone, @member_id, @trigger, @steps, @mention_channel,
        @created_by);

-- name: GetWorkflow :one
-- A workflow that is not removed, with whether its bot is still an active member and in how many channels that
-- are not deleted it is switched on.
select sqlc.embed(w),
       (m.status = 'active')::boolean as bot_active,
       (select count(*)
        from workflow_channels wc
        join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
        where wc.space_id = w.space_id
          and wc.workflow_id = w.id
          and c.deleted_at is null) as channel_count
from workflows w
join memberships m on m.space_id = w.space_id and m.id = w.member_id
where w.space_id = @space_id
  and w.id = @id
  and w.removed_at is null;

-- name: LockWorkflow :one
-- For a change of the workflow, after the Space and the conversations. A removed one is not there.
select *
from workflows
where space_id = @space_id
  and id = @id
  and removed_at is null
for update;

-- name: ShareWorkflow :one
-- For the start of a run: the workflow stays as it is until the run is stored, so that removing or unpublishing it
-- waits and then finds the run. A removed one is not there.
select *
from workflows
where space_id = @space_id
  and id = @id
  and removed_at is null
for share;

-- name: ReadWorkflow :one
-- A workflow as the engine reads it before a step, without a lock: also a removed one, whose runs it ends.
select *
from workflows
where space_id = @space_id
  and id = @id;

-- name: LockWorkflowOfRun :one
-- For the engine, before it locks a run: also a removed workflow, whose runs it ends.
select *
from workflows
where space_id = @space_id
  and id = @id
for update;

-- name: ListWorkflows :many
-- By name; after_name and after_id are the last entry of the previous page. The same columns as GetWorkflow.
select sqlc.embed(w),
       (m.status = 'active')::boolean as bot_active,
       (select count(*)
        from workflow_channels wc
        join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
        where wc.space_id = w.space_id
          and wc.workflow_id = w.id
          and c.deleted_at is null) as channel_count,
       lower(w.name collate name_order)::text as sort_name
from workflows w
join memberships m on m.space_id = w.space_id and m.id = w.member_id
where w.space_id = @space_id
  and w.removed_at is null
  and (lower(w.name collate name_order), w.id) > (@after_name::text, @after_id::uuid)
order by lower(w.name collate name_order), w.id
limit @max_rows;

-- name: UpdateWorkflow :exec
-- What the form of a workflow saves; the version counts it.
update workflows
set name            = @name,
    description     = @description,
    emoji           = @emoji,
    time_zone       = @time_zone,
    trigger         = @trigger,
    steps           = @steps,
    mention_channel = @mention_channel,
    version         = version + 1,
    updated_at      = now()
where space_id = @space_id
  and id = @id;

-- name: SetWorkflowState :exec
-- Published, a draft again, or switched off by the system with its reason. Every such change starts the count of
-- failed runs anew, and the version counts it: a form that was read before saves no longer.
update workflows
set state        = @state,
    state_reason = sqlc.narg('state_reason'),
    failed_runs  = 0,
    version      = version + 1,
    updated_at   = now()
where space_id = @space_id
  and id = @id;

-- name: SetWorkflowSecret :exec
-- The secret the workflow signs the calls of its web request steps with, sealed. It is no field of the form: the
-- version stays.
update workflows
set secret = @secret
where space_id = @space_id
  and id = @id;

-- name: NoteWorkflowRunEnded :one
-- Counts the runs that failed in a row: one more after a failed run, none after one that succeeded.
update workflows
set failed_runs = case when @failed::boolean then failed_runs + 1 else 0 end
where space_id = @space_id
  and id = @id
returning failed_runs;

-- name: RemoveWorkflow :exec
update workflows
set removed_at = now(),
    version    = version + 1
where space_id = @space_id
  and id = @id
  and removed_at is null;

-- name: CountWorkflowsOfChannel :one
-- How many workflows are switched on in the channel. The caller holds the lock of the channel.
select count(*)
from workflow_channels
where space_id = @space_id
  and conversation_id = @conversation_id;

-- name: CreateWorkflowChannel :exec
-- secret_hash is the hash of the address of a workflow that starts from a webhook, null for any other trigger.
insert into workflow_channels (space_id, id, workflow_id, conversation_id, activated_by, secret_hash)
values (@space_id, @id, @workflow_id, @conversation_id, @activated_by, sqlc.narg(secret_hash));

-- name: GetWorkflowChannel :one
-- The activation of a workflow in a channel that is not deleted, whether the channel takes messages, which an
-- archived one does not, whether the bot of the workflow is in it, and whether it has an address for the trigger
-- webhook.
select wc.id, wc.conversation_id, wc.activated_by, wc.activated_at,
       (c.archived_at is null)::boolean as channel_open,
       exists (select 1
               from workflows w
               join conversation_members cm on cm.space_id = w.space_id and cm.member_id = w.member_id
               where w.space_id = wc.space_id
                 and w.id = wc.workflow_id
                 and cm.conversation_id = wc.conversation_id)::boolean as bot_in_channel,
       (wc.secret_hash is not null)::boolean as has_address
from workflow_channels wc
join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
where wc.space_id = @space_id
  and wc.workflow_id = @workflow_id
  and wc.conversation_id = @conversation_id
  and c.deleted_at is null;

-- name: ListActivationsOfWorkflow :many
-- The activations of a workflow in channels that are not deleted, by the time of the activation, with the columns
-- of GetWorkflowChannel and whether @member_id sees the channel: a public one, or one they belong to.
select wc.id, wc.conversation_id, wc.activated_by, wc.activated_at,
       (c.archived_at is null)::boolean as channel_open,
       exists (select 1
               from workflows w
               join conversation_members cm on cm.space_id = w.space_id and cm.member_id = w.member_id
               where w.space_id = wc.space_id
                 and w.id = wc.workflow_id
                 and cm.conversation_id = wc.conversation_id)::boolean as bot_in_channel,
       (wc.secret_hash is not null)::boolean as has_address,
       (c.kind = 'public' or exists (select 1
                                     from conversation_members own
                                     where own.space_id = wc.space_id
                                       and own.conversation_id = wc.conversation_id
                                       and own.member_id = @member_id))::boolean as visible
from workflow_channels wc
join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
where wc.space_id = @space_id
  and wc.workflow_id = @workflow_id
  and c.deleted_at is null
order by wc.activated_at, wc.id;

-- name: ListConversationsOfWorkflow :many
-- The channels a workflow is switched on in, for the event that tells them.
select conversation_id
from workflow_channels
where space_id = @space_id
  and workflow_id = @workflow_id
order by conversation_id;

-- name: DeleteWorkflowChannel :execrows
delete from workflow_channels
where space_id = @space_id
  and workflow_id = @workflow_id
  and conversation_id = @conversation_id;

-- name: DeleteWorkflowChannels :exec
-- A removed workflow is switched on nowhere.
delete from workflow_channels
where space_id = @space_id
  and workflow_id = @workflow_id;

-- name: ListWorkflowsOfChannel :many
-- The published workflows that are switched on in a channel, by name, with whether each runs there now: its bot
-- an active member and in the channel. The caller knows whether the channel is archived. The steps say which hosts
-- a workflow calls and whether it opens a form when it starts.
select w.id, w.name, w.emoji, w.description, w.trigger, w.steps,
       (m.status = 'active')::boolean as bot_active,
       exists (select 1
               from conversation_members cm
               where cm.space_id = w.space_id
                 and cm.conversation_id = wc.conversation_id
                 and cm.member_id = w.member_id)::boolean as bot_in_channel
from workflow_channels wc
join workflows w on w.space_id = wc.space_id and w.id = wc.workflow_id
join memberships m on m.space_id = w.space_id and m.id = w.member_id
where wc.space_id = @space_id
  and wc.conversation_id = @conversation_id
  and w.removed_at is null
  and w.state = 'published'
order by lower(w.name collate name_order), w.id;

-- name: LockWorkflowRunQuota :exec
-- Puts the starts of runs in one Space in a row, so that two at once do not exceed a cap together and the same
-- client id is stored once. The lock belongs to nothing else and ends with the transaction.
select pg_advisory_xact_lock(hashtextextended('nacho.workflow_runs:' || @space::text, 0));

-- name: CountUnfinishedWorkflowRuns :one
-- The runs that have not ended, of one workflow and of the whole Space. The caller holds LockWorkflowRunQuota.
select count(*) filter (where workflow_id = @workflow_id) as of_workflow,
       count(*) as of_space
from workflow_runs
where space_id = @space_id
  and ended_at is null;

-- name: GetWorkflowRunByClientID :one
select *
from workflow_runs
where space_id = @space_id
  and workflow_id = @workflow_id
  and conversation_id = @conversation_id
  and started_by = @started_by
  and client_id = @client_id;

-- name: CreateWorkflowRun :one
insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps, started_by,
                           client_id, position, variables, job_id)
values (@space_id, @id, @workflow_id, @workflow_version, @conversation_id, @trigger, @steps, @started_by,
        @client_id, @position, @variables, @job_id)
returning *;

-- name: GetRunOfWorkflow :one
-- A run of the workflow; whether @member_id sees its channel: a public one, or one they belong to.
select sqlc.embed(r),
       (c.deleted_at is null and (c.kind = 'public' or exists (
           select 1
           from conversation_members own
           where own.space_id = r.space_id
             and own.conversation_id = r.conversation_id
             and own.member_id = @member_id)))::boolean as visible
from workflow_runs r
join conversations c on c.space_id = r.space_id and c.id = r.conversation_id
where r.space_id = @space_id
  and r.workflow_id = @workflow_id
  and r.id = @id;

-- name: ListRunsOfWorkflow :many
-- The history of a workflow, newest first; before_at and before_id are the last entry of the previous page. With
-- @state only the runs in that state. The same columns as GetRunOfWorkflow.
select sqlc.embed(r),
       (c.deleted_at is null and (c.kind = 'public' or exists (
           select 1
           from conversation_members own
           where own.space_id = r.space_id
             and own.conversation_id = r.conversation_id
             and own.member_id = @member_id)))::boolean as visible
from workflow_runs r
join conversations c on c.space_id = r.space_id and c.id = r.conversation_id
where r.space_id = @space_id
  and r.workflow_id = @workflow_id
  and (sqlc.narg('state')::text is null or r.state = sqlc.narg('state'))
  and (sqlc.narg('before_at')::timestamptz is null
       or (r.started_at, r.id) < (sqlc.narg('before_at')::timestamptz, @before_id::uuid))
order by r.started_at desc, r.id desc
limit @max_rows;

-- name: ListWorkflowRunSteps :many
-- The executed steps of a run, in the order of execution.
select step_id, type, outcome, failure, status, duration_ms, at, member_id, branch, branch_name
from workflow_run_steps
where space_id = @space_id
  and run_id = @run_id
order by ordinal, step_id;

-- name: ReadWorkflowRun :one
-- A run as the engine reads it before a step, without a lock.
select *
from workflow_runs
where space_id = @space_id
  and id = @id;

-- name: LockWorkflowRun :one
-- A run is locked last: after its workflow, and after a conversation and a message.
select *
from workflow_runs
where space_id = @space_id
  and id = @id
for update;

-- name: AddWorkflowRunStep :exec
-- What a step of a run came to; for a call, the status of the answer and how long it took; for a form, who filled it
-- in; for a step branch the way it took and the name of that branch. A repeated attempt of the job notes it once.
insert into workflow_run_steps (space_id, run_id, step_id, ordinal, type, outcome, failure, status, duration_ms,
                                member_id, branch, branch_name)
select @space_id, @run_id, @step_id,
       (select count(*) from workflow_run_steps s where s.space_id = @space_id and s.run_id = @run_id),
       @type, @outcome, sqlc.narg('failure'), sqlc.narg('status'), sqlc.narg('duration_ms'), sqlc.narg('member_id'),
       sqlc.narg('branch')::smallint, sqlc.narg('branch_name')
on conflict do nothing;

-- name: AdvanceWorkflowRun :exec
-- The run goes on with the step that is due next, also after the wait of a delay.
update workflow_runs
set state         = 'running',
    position      = @position,
    variables     = @variables,
    waiting_until = null
where space_id = @space_id
  and id = @id;

-- name: DelayWorkflowRun :exec
-- The step that is due is a delay: the run waits until @until, when the job @job_id goes on with it.
update workflow_runs
set state         = 'waiting',
    waiting_until = @until,
    job_id        = @job_id
where space_id = @space_id
  and id = @id;

-- name: HandWorkflowRunTo :exec
-- The step that is due goes on in another job, such as the call of a web request step in its own queue.
update workflow_runs
set state  = 'running',
    job_id = @job_id
where space_id = @space_id
  and id = @id;

-- name: SpendWorkflowRequestBudget :one
-- Counts one call of a web request step against the minute of the Space and returns the minute with what it has
-- used, this call included. A new minute starts once the last one is over (window_start before minute_ago).
insert into workflow_request_budgets (space_id, window_start, used)
values (@space_id, @now, 1)
on conflict (space_id) do update
    set window_start = case
                           when workflow_request_budgets.window_start <= sqlc.arg(minute_ago)::timestamptz then excluded.window_start
                           else workflow_request_budgets.window_start end,
        used         = case
                           when workflow_request_budgets.window_start <= sqlc.arg(minute_ago)::timestamptz then 1
                           else workflow_request_budgets.used + 1 end
returning window_start, used;

-- name: WaitWorkflowRun :exec
-- The step that is due sent its buttons: the run waits for them, and no job is due for it meanwhile.
update workflow_runs
set state              = 'waiting',
    waiting_message_id = @message_id,
    job_id             = null
where space_id = @space_id
  and id = @id;

-- name: ResumeWorkflowRun :exec
-- Somebody chose, or a call of a web request step was answered: the run goes on with the step that is due next, by
-- the job that is due for it now.
update workflow_runs
set state              = 'running',
    position           = @position,
    variables          = @variables,
    job_id             = @job_id,
    waiting_message_id = null
where space_id = @space_id
  and id = @id;

-- name: FindRunWaitingFor :many
-- The run that waits for the buttons of a message, without a lock.
select id, workflow_id
from workflow_runs
where space_id = @space_id
  and waiting_message_id = @message_id
order by id;

-- name: ListWaitingMessages :many
-- Of the messages @message_ids that runs wait for, those not deleted in a conversation @member_id sees: a public
-- channel, or one they belong to; with the conversation, for the history.
select m.id, m.conversation_id
from messages m
join conversations c on c.space_id = m.space_id and c.id = m.conversation_id
where m.space_id = @space_id
  and m.id = any (@message_ids::uuid[])
  and m.deleted_at is null
  and c.deleted_at is null
  and (c.kind = 'public' or exists (
      select 1
      from conversation_members own
      where own.space_id = m.space_id
        and own.conversation_id = m.conversation_id
        and own.member_id = @member_id));

-- name: EndWorkflowRun :exec
-- The run has ended: succeeded, failed with its reason and step, cancelled, expired, or stopped at its step. Its
-- variables and its copy of the steps go with it: the history holds no content.
update workflow_runs
set state              = @state,
    failure            = sqlc.narg('failure'),
    failed_step        = sqlc.narg('failed_step'),
    stopped_step       = sqlc.narg('stopped_step'),
    position           = null,
    variables          = null,
    steps              = '[]',
    job_id             = null,
    waiting_message_id = null,
    waiting_until      = null,
    ended_at           = now()
where space_id = @space_id
  and id = @id
  and ended_at is null;

-- name: CancelWorkflowRuns :many
-- Cancels the runs of a workflow that have not ended and returns, for each, the job that was due for it, also the one
-- queued for the end of a delay, and the message whose buttons it waited for. The caller holds the lock of the
-- workflow.
with unfinished as (
    select r.space_id, r.id, r.job_id, r.waiting_message_id
    from workflow_runs r
    where r.space_id = @space_id
      and r.workflow_id = @workflow_id
      and r.ended_at is null
    order by r.id
    for update),
cancelled as (
    update workflow_runs r
    set state              = 'cancelled',
        position           = null,
        variables          = null,
        steps              = '[]',
        job_id             = null,
        waiting_message_id = null,
        waiting_until      = null,
        ended_at           = now()
    from unfinished
    where r.space_id = unfinished.space_id
      and r.id = unfinished.id
    returning r.id)
select unfinished.job_id, unfinished.waiting_message_id
from unfinished
join cancelled on cancelled.id = unfinished.id;

-- name: RemoveOldWorkflowRuns :one
-- Across all Spaces; the schema answers this through a function of its own.
select nacho_remove_old_workflow_runs(@ended_before, @max_rows)::integer as removed;

-- name: RemoveRemovedWorkflows :one
-- Across all Spaces; the schema answers this through a function of its own.
select nacho_remove_removed_workflows(@removed_before, @max_rows)::integer as removed;

-- name: ListWorkflowsForExport :many
-- One page of the workflows of the Space that are not removed.
select id, name, description, emoji, time_zone, member_id, trigger, steps, state, state_reason, mention_channel,
       created_by, created_at, updated_at
from workflows
where space_id = @space_id
  and removed_at is null
  and id > @after
order by id
limit @max_rows;

-- name: ListWorkflowChannelsForExport :many
-- In which of the conversations @conversation_ids the workflows @workflow_ids are switched on.
select workflow_id, conversation_id, activated_by, activated_at
from workflow_channels
where space_id = @space_id
  and workflow_id = any (@workflow_ids::uuid[])
  and conversation_id = any (@conversation_ids::uuid[])
order by workflow_id, activated_at, id;

-- name: ListOwnWorkflowRunsForExport :many
-- One page of the runs @member_id started that are still stored, with the name of their workflow.
select r.id, r.workflow_id, w.name as workflow_name, r.conversation_id, r.state, r.started_at, r.ended_at
from workflow_runs r
join workflows w on w.space_id = r.space_id and w.id = r.workflow_id
where r.space_id = @space_id
  and r.started_by = @member_id
  and r.id > @after
order by r.id
limit @max_rows;

-- name: ListOwnFormAnswersForExport :many
-- One page of the runs that have not ended in which @member_id filled in a form: one of their variables
-- steps.<key>.member holds them. The caller tells forms from buttons, which name who chose the same way, by the run's
-- copy of its steps.
select r.id, r.workflow_id, w.name as workflow_name, r.steps, r.variables
from workflow_runs r
join workflows w on w.space_id = r.space_id and w.id = r.workflow_id
where r.space_id = @space_id
  and r.ended_at is null
  and r.id > @after
  and exists (select 1
              from jsonb_each(r.variables) v
              where v.key like 'steps.%.member'
                and v.value ->> 'type' = 'member'
                and v.value ->> 'value' = @member_id::text)
order by r.id
limit @max_rows;

-- name: ListAuditWorkflows :many
-- The names of workflows the audit log names, removed ones included while their row is still there.
select id, name
from workflows
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListListeningWorkflows :many
-- The published workflows with one of the triggers @kinds that are switched on in one of the conversations
-- @conversation_ids and run there now: their bot an active member and in the channel, the channel neither archived nor
-- deleted. In the order of their ID, with their trigger and the moment of the transaction, which is when its members
-- joined. The hook asks this in the transaction of every change that can start a workflow: one read by the index of the
-- activations of a conversation, which finds nothing in a channel without workflows.
select wc.conversation_id, w.id as workflow_id, w.trigger, now()::timestamptz as at
from workflow_channels wc
join workflows w on w.space_id = wc.space_id and w.id = wc.workflow_id
join memberships m on m.space_id = w.space_id and m.id = w.member_id and m.status = 'active'
join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
                    and c.archived_at is null and c.deleted_at is null
join conversation_members cm on cm.space_id = wc.space_id and cm.conversation_id = wc.conversation_id
                            and cm.member_id = w.member_id
where wc.space_id = @space_id
  and wc.conversation_id = any (@conversation_ids::uuid[])
  and w.state = 'published'
  and w.removed_at is null
  and w.trigger ->> 'kind' = any (@kinds::text[])
order by w.id;

-- name: ListTriggeredWorkflows :many
-- The published workflows with the trigger @kind that are switched on in a channel, in the order of their ID, as
-- they are locked, with whether each runs there now: its bot an active member and in the channel, and the channel
-- neither archived nor deleted.
select sqlc.embed(w),
       (m.status = 'active' and c.archived_at is null and c.deleted_at is null and exists (
           select 1
           from conversation_members cm
           where cm.space_id = w.space_id
             and cm.conversation_id = wc.conversation_id
             and cm.member_id = w.member_id))::boolean as runs
from workflow_channels wc
join workflows w on w.space_id = wc.space_id and w.id = wc.workflow_id
join memberships m on m.space_id = w.space_id and m.id = w.member_id
join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
where wc.space_id = @space_id
  and wc.conversation_id = @conversation_id
  and w.removed_at is null
  and w.state = 'published'
  and w.trigger ->> 'kind' = @kind::text
order by w.id;

-- name: GetTriggerMessage :one
-- The message of a trigger, with whether its author is a person: only what a person writes or reacts to counts. A
-- deleted message is not there, nor is one that deletes itself: its text goes to no workflow, and none could answer it.
select msg.id, msg.body, msg.author_id, msg.thread_root_id, msg.conversation_seq, (m.kind = 'person')::boolean as by_person
from messages msg
join memberships m on m.space_id = msg.space_id and m.id = msg.author_id
where msg.space_id = @space_id
  and msg.conversation_id = @conversation_id
  and msg.id = @id
  and msg.deleted_at is null
  and not exists (select 1 from self_deleting_messages s where s.space_id = msg.space_id and s.message_id = msg.id);

-- name: GetTriggerReaction :one
-- Whether the reaction of a trigger is still there, whether it is a person's, and the spelling the message carries
-- it under now.
select (m.kind = 'person')::boolean as by_person, r.emoji
from reactions r
join memberships m on m.space_id = r.space_id and m.id = r.member_id
where r.space_id = @space_id
  and r.message_id = @message_id
  and r.member_id = @member_id
  and r.emoji_key = @emoji_key::text;

-- name: ListPeopleIn :many
-- Which of the members @ids of the Space are people, whatever their status: a bot and the stand-in of another Space
-- choose nothing, so buttons name only people as those who may choose.
select id
from memberships
where space_id = @space_id
  and id = any (@ids::uuid[])
  and kind = 'person';

-- name: ListJoinedPeople :many
-- The people who joined a channel at one moment, the moment of the transaction that let them in, and are still in
-- it: whoever left since, or left and came back later, joined at another moment. In the order of their ID.
select cm.member_id
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.joined_at = @joined_at
  and m.kind = 'person'
  and m.status = 'active'
order by cm.member_id;

-- name: ListStartedTriggerKeys :many
-- Which of the trigger keys @keys a run of the workflow already carries. The caller holds LockWorkflowRunQuota.
select trigger_key::uuid
from workflow_runs
where space_id = @space_id
  and workflow_id = @workflow_id
  and trigger_key = any (@keys::uuid[]);

-- name: CreateTriggeredWorkflowRun :exec
-- A run a trigger started; nobody started it, and its trigger key keeps a second one for the same change out.
insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps, trigger_key,
                           position, variables, job_id)
values (@space_id, @id, @workflow_id, @workflow_version, @conversation_id, @trigger, @steps, @trigger_key,
        @position, @variables, @job_id);

-- name: CountCappedStart :exec
-- Counts the runs a cap kept the workflow from starting, in the hour it happened. The caller holds
-- LockWorkflowRunQuota.
insert into workflow_capped_starts (space_id, workflow_id, hour, count)
values (@space_id, @workflow_id, date_trunc('hour', now()), @count)
on conflict (space_id, workflow_id, hour) do update
set count = workflow_capped_starts.count + excluded.count;

-- name: ForgetOldCappedStarts :exec
-- What the history no longer shows, a day after it happened.
delete from workflow_capped_starts
where space_id = @space_id
  and workflow_id = @workflow_id
  and hour < now() - interval '25 hours';

-- name: CountRecentCappedStarts :one
-- How many runs the caps kept the workflow from starting in the last 24 hours, counted by the hour.
select coalesce(sum(count), 0)::integer
from workflow_capped_starts
where space_id = @space_id
  and workflow_id = @workflow_id
  and hour > now() - interval '24 hours';

-- name: WorkflowHookOf :one
-- The activation an address of the trigger webhook names, with the hash of its secret, before anybody knows its Space
-- (nacho_workflow_hook); nothing for one without an address or whose channel or Space is deleted. Whether the workflow
-- runs there the caller asks in the Space.
select space_id, id, secret_hash
from nacho_workflow_hook(@id::uuid);

-- name: GetWorkflowHook :one
-- An activation by its ID, with the hash of its address, for a call of the address in the Space it named.
select workflow_id, conversation_id, secret_hash
from workflow_channels
where space_id = @space_id
  and id = @id;

-- name: EndWorkflowAddresses :exec
-- Ends the addresses of every activation of a workflow whose trigger is no longer webhook: switching back gives none
-- of them its old address again. The caller holds the workflow locked.
update workflow_channels
set secret_hash = null
where space_id = @space_id
  and workflow_id = @workflow_id
  and secret_hash is not null;

-- name: SetWorkflowChannelAddress :exec
-- A new address for the activation of a workflow in a channel; the previous one no longer starts it. The caller holds
-- the workflow locked.
update workflow_channels
set secret_hash = @secret_hash,
    reissued_at = now()
where space_id = @space_id
  and workflow_id = @workflow_id
  and conversation_id = @conversation_id;

-- name: GetWorkflowRunByTriggerKey :one
-- The run of the workflow that carries the trigger key: the one a call with the same Idempotency-Key started. The
-- caller holds LockWorkflowRunQuota.
select id
from workflow_runs
where space_id = @space_id
  and workflow_id = @workflow_id
  and trigger_key = @trigger_key;

-- name: CountActivePeopleIn :one
-- How many of the members @ids are people active in the Space, by the rules of FindActiveMemberByEmail: a bot, the
-- stand-in of another Space and a member whose account is being deleted are none. A call of a workflow's address names
-- a member by ID or by address, and both lead to the same people (specification 3.25).
select count(*)
from memberships m
join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and m.kind = 'person'
  and m.status = 'active'
  and a.deleted_at is null;

-- name: FindActiveMemberByEmail :one
-- The active member of the Space, a person, whose account has the address, compared without regard to case as
-- everywhere (specification 5.6). Nothing for an address nobody has, one whose account is only in other Spaces and
-- that of a member who is deactivated, removed or whose account is being deleted.
select m.id
from memberships m
join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.kind = 'person'
  and m.status = 'active'
  and a.deleted_at is null
  and lower(a.email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
order by m.id
limit 1;

-- name: CountLiveChannelsIn :one
-- How many of the given conversations are channels of the Space that are not deleted.
select count(*)
from conversations
where space_id = @space_id
  and id = any (@ids::uuid[])
  and kind in ('public', 'private')
  and deleted_at is null;
-- name: SetWorkflowSchedule :exec
-- The job of the schedule that is due and its time: a new one when the workflow is published or its schedule or time
-- zone changes, none when it is unpublished, removed or switched off. A schedule planned anew starts without the time
-- the one before came due, so that a "once" that replaced one whose time came does not show that time as its own. The
-- version stays: no form saved anything.
update workflows
set schedule_job_id   = sqlc.narg('schedule_job_id'),
    next_run_at       = sqlc.narg('next_run_at'),
    last_scheduled_at = case when sqlc.narg('next_run_at')::timestamptz is null then last_scheduled_at end
where space_id = @space_id
  and id = @id;

-- name: NoteWorkflowScheduleDue :exec
-- The schedule came due at @due_at: the job of the next time and that time, or none after the last one.
update workflows
set schedule_job_id   = sqlc.narg('schedule_job_id'),
    next_run_at       = sqlc.narg('next_run_at'),
    last_scheduled_at = @due_at
where space_id = @space_id
  and id = @id;

-- name: HoldScheduleConversations :many
-- Holds the channels a workflow is switched on in that are not deleted, in the order of their ID, as the job of its
-- schedule does before it locks the workflow: the runs refer to them, and whoever locks one with for update, such as
-- archiving it, waits for the job, and the other way round (HoldConversation).
select c.id
from workflow_channels wc
join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
where wc.space_id = @space_id
  and wc.workflow_id = @workflow_id
  and c.deleted_at is null
order by c.id
for key share of c;

-- name: ListScheduleActivations :many
-- The activations of a workflow among the channels @conversation_ids that it had at @due_at, the time its schedule
-- came due, in the order of their channel's ID, with whether the workflow runs there now: its bot in the channel, and
-- the channel neither archived nor deleted. One switched on later, while the job ran late, takes part from the next
-- time on. The caller holds those channels and the workflow.
select wc.id, wc.conversation_id,
       (c.archived_at is null and c.deleted_at is null and exists (
           select 1
           from conversation_members cm
           where cm.space_id = w.space_id
             and cm.conversation_id = wc.conversation_id
             and cm.member_id = w.member_id))::boolean as runs
from workflow_channels wc
join workflows w on w.space_id = wc.space_id and w.id = wc.workflow_id
join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
where wc.space_id = @space_id
  and wc.workflow_id = @workflow_id
  and wc.conversation_id = any (@conversation_ids::uuid[])
  and wc.activated_at <= @due_at::timestamptz
order by wc.conversation_id;
