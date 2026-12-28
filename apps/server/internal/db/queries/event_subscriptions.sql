-- name: CreateEventSubscription :exec
insert into event_subscriptions (space_id, id, member_id, url, event_types, secret, created_by)
values (@space_id, @id, @member_id, @url, @event_types, @secret, @created_by);

-- name: CountEventSubscriptionsOfBot :one
-- The subscriptions of a bot. The caller holds the lock of the bot.
select count(*)
from event_subscriptions
where space_id = @space_id
  and member_id = @member_id;

-- name: GetEventSubscription :one
-- One subscription of a bot, without its secret.
select id, member_id, url, event_types, created_by, created_at, version, failing_since, disabled_at, paused_until
from event_subscriptions
where space_id = @space_id
  and member_id = @member_id
  and id = @id;

-- name: ListEventSubscriptionsOfBot :many
-- The subscriptions of a bot, the oldest first. The same columns as GetEventSubscription.
select id, member_id, url, event_types, created_by, created_at, version, failing_since, disabled_at, paused_until
from event_subscriptions
where space_id = @space_id
  and member_id = @member_id
order by created_at, id;

-- name: LockEventSubscription :one
-- A subscription that is about to be changed, enabled or removed, with what calling it needs. Whatever writes a
-- subscription or its calls locks it like this first, so they take turns. A transaction that queues calls of it holds
-- it for key share and does not wait for this lock (only a removal waits, at its delete, for such a transaction), and
-- a pause there passes over a subscription locked like this (PauseEventSubscription).
select id, url, secret, version, failing_since, disabled_at, generation, gap_since
from event_subscriptions
where space_id = @space_id
  and member_id = @member_id
  and id = @id
for no key update;

-- name: UpdateEventSubscription :one
-- A new address starts without the failures of the old one, its timeouts included: their results say nothing about it.
-- What the old address may have missed since they began stays in gap_since, which it returns with what a resync to the
-- new address needs.
update event_subscriptions
set failing_since = case when url = @url then failing_since end,
    timeouts      = case when url = @url then timeouts else 0 end,
    held_until    = case when url = @url then held_until end,
    gap_since     = case when url = @url then gap_since else least(gap_since, failing_since) end,
    url           = @url,
    event_types   = @event_types,
    version       = version + 1
where space_id = @space_id
  and id = @id
returning gap_since, generation, disabled_at;

-- name: ReplaceEventSubscriptionSecret :exec
-- A new secret is a new version: a challenge asked with the old one no longer counts (UpdateEventSubscription,
-- EnableEventSubscription in internal/spaces). Like a new address, it starts without the failures of before: an
-- address that knows the new secret may have rejected only the old one. What the address may have missed since they
-- began stays in gap_since.
update event_subscriptions
set secret        = @secret,
    failing_since = null,
    timeouts      = 0,
    held_until    = null,
    gap_since     = least(gap_since, failing_since),
    version       = version + 1
where space_id = @space_id
  and id = @id;

-- name: EnableEventSubscription :exec
-- Enabled again: it starts afresh, without the failures and the pause of before. gap_since stays until the resync that
-- names it arrives.
update event_subscriptions
set disabled_at   = null,
    failing_since = null,
    timeouts      = 0,
    held_until    = null,
    paused_until  = null,
    version       = version + 1
where space_id = @space_id
  and id = @id;

-- name: DeleteEventSubscription :exec
delete from event_subscriptions
where space_id = @space_id
  and id = @id;

-- name: DeleteEventSubscriptionsOfBot :exec
-- With a bot that is removed go its subscriptions, and their calls that wait. They are locked in the order of their ID
-- first, the order in which a change that queues calls holds them (MatchEventSubscriptions).
delete from event_subscriptions d
where d.space_id = sqlc.arg(space_id)
  and d.id in (select l.id
               from event_subscriptions l
               where l.space_id = sqlc.arg(space_id)
                 and l.member_id = sqlc.arg(member_id)
               order by l.id
               for update);

-- name: MatchEventSubscriptions :many
-- The subscriptions that may hear of what happened: enabled ones whose bot belongs to one of the conversations, or is
-- one of the members that joined or left one. conversation_ids are those of the given ones the bot belongs to. Each is
-- held for key share, as the calls queued for it reference it: one removed meanwhile is left out instead of failing
-- the change.
select s.id, s.member_id, s.event_types, s.paused_until, s.generation,
       array(select cm.conversation_id
             from conversation_members cm
             where cm.space_id = s.space_id
               and cm.member_id = s.member_id
               and cm.conversation_id = any (sqlc.arg(conversation_ids)::uuid[]))::uuid[] as conversation_ids
from event_subscriptions s
join memberships m on m.space_id = s.space_id and m.id = s.member_id and m.status = 'active'
where s.space_id = @space_id
  and s.disabled_at is null
  and (s.member_id = any (sqlc.arg(member_ids)::uuid[])
       or exists (select 1
                  from conversation_members cm
                  where cm.space_id = s.space_id
                    and cm.member_id = s.member_id
                    and cm.conversation_id = any (sqlc.arg(conversation_ids)::uuid[])))
order by s.id
for key share of s;

-- name: CountPendingDeliveries :one
-- How many calls of a subscription wait, counted up to max_rows.
select count(*)
from (select 1
      from event_deliveries
      where space_id = @space_id
        and subscription_id = @subscription_id
        and state = 'pending'
      limit sqlc.arg(max_rows)::integer) pending;

-- name: CountPendingDeliveriesOfSpace :one
-- How many calls of all subscriptions of a Space wait, counted up to max_rows: the more, the later its next ones come
-- (callPriority in internal/spaces).
select count(*)
from (select 1
      from event_deliveries
      where space_id = @space_id
        and state = 'pending'
      limit sqlc.arg(max_rows)::integer) pending;

-- name: PauseEventSubscription :one
-- Pauses a subscription from gap_start until the given time, unless it is paused or disabled already, and returns since
-- when its address may have missed calls: gap_start, or an earlier gap no resync that arrived has named yet. The resync
-- after the pause names all of it, so that it clears the gap when it arrives (AcknowledgeEventGap), and carries the
-- generation the subscription has now: it may have been disabled and enabled since the caller read it. It runs in the
-- transaction of a change, which holds the subscription for key share: one that is locked for a change at the moment
-- (LockEventSubscription) is passed over instead of waited for, as a removal would wait for this transaction in turn.
-- No row then, nor for one another change paused meanwhile: the caller queues the calls after all.
update event_subscriptions s
set paused_until = @paused_until,
    gap_since    = coalesce(s.gap_since, sqlc.arg(gap_start)::timestamptz)
from (select f.id as free_id
      from event_subscriptions f
      where f.space_id = sqlc.arg(space_id)
        and f.id = sqlc.arg(id)
        and f.disabled_at is null
        and (f.paused_until is null or f.paused_until <= now())
      for no key update skip locked) free
where s.space_id = sqlc.arg(space_id)
  and s.id = free.free_id
returning s.gap_since::timestamptz as gap_since, s.generation;

-- name: InsertEventDeliveries :exec
insert into event_deliveries (space_id, id, subscription_id, event_type)
select @space_id, unnest(sqlc.arg(ids)::uuid[]), unnest(sqlc.arg(subscription_ids)::uuid[]),
       unnest(sqlc.arg(event_types)::text[]);

-- name: InsertFinishedEventDelivery :exec
-- A call made at once, in the request: a test event.
insert into event_deliveries (space_id, id, subscription_id, event_type, state, attempts, status, error, duration_ms,
                              attempted_at, finished_at)
values (@space_id, @id, @subscription_id, @event_type, @state, 1, @status, @error, @duration_ms, now(), now());

-- name: GetEventSubscriptionForDelivery :one
-- What a call of a subscription needs, when it is made: the subscription as it is now.
select s.member_id, s.url, s.secret, s.event_types, s.disabled_at, s.generation, s.held_until, d.state, d.event_type,
       d.attempts, d.attempted_at
from event_subscriptions s
join event_deliveries d on d.space_id = s.space_id and d.subscription_id = s.id
where s.space_id = @space_id
  and s.id = @subscription_id
  and d.id = @delivery_id;

-- name: LockEventSubscriptionOfCall :one
-- The subscription of a call, locked before the call's row is written, as LockEventSubscription does before a change:
-- the job of a call, a change and a removal take turns, and each takes the subscription before its calls. Returns the
-- address, the sealed secret and the timeouts in a row it has now.
select url, secret, timeouts, held_until
from event_subscriptions
where space_id = @space_id
  and id = @id
for no key update;

-- name: RecordDeliveryAttempt :execrows
-- The outcome of one attempt, for a call that is still pending: one that disabling the subscription finished meanwhile
-- stays finished. state stays pending while the call is retried.
update event_deliveries
set state        = @state,
    attempts     = attempts + 1,
    status       = sqlc.narg(status),
    error        = sqlc.narg(error),
    duration_ms  = sqlc.narg(duration_ms),
    attempted_at = now(),
    finished_at  = case when @state::text = 'pending' then null else now() end
where space_id = @space_id
  and id = @id
  and state = 'pending';

-- name: FinishPendingDeliveries :exec
-- The calls of a subscription that is disabled are not made any more: those attempted before failed.
update event_deliveries
set state       = case when attempts > 0 then 'failed' else 'dropped' end,
    finished_at = now()
where space_id = @space_id
  and subscription_id = @subscription_id
  and state = 'pending';

-- name: DropEventDelivery :execrows
-- A call that is not made (any more): the bot may no longer read what it is about, the subscription is disabled, or
-- its retry came after its time. One that was attempted before failed. Writes nothing for a call that is finished.
update event_deliveries
set state       = case when attempts > 0 then 'failed' else 'dropped' end,
    finished_at = now()
where space_id = @space_id
  and id = @id
  and state = 'pending';

-- name: FinishAbandonedDeliveries :exec
-- A call still waiting long after its day lost its job: River gave it up after its last attempt without the job
-- finishing the call, as when the pod died then. It ends as a call that is not made, and counts against nothing.
update event_deliveries
set state       = case when attempts > 0 then 'failed' else 'dropped' end,
    finished_at = now()
where space_id = @space_id
  and subscription_id = @subscription_id
  and state = 'pending'
  and created_at < @abandoned_before;

-- name: TrimEventDeliveries :exec
-- Of the finished calls of a subscription only the last max_rows stay, and none older than kept_after.
delete from event_deliveries d
where d.space_id = @space_id
  and d.subscription_id = @subscription_id
  and d.state <> 'pending'
  and (d.created_at < @kept_after
       or d.id not in (select k.id
                       from event_deliveries k
                       where k.space_id = @space_id
                         and k.subscription_id = @subscription_id
                         and k.state <> 'pending'
                       order by k.created_at desc, k.id desc
                       limit sqlc.arg(max_rows)::integer));

-- name: ListEventDeliveries :many
-- The last calls of a subscription since kept_after, the newest first.
select id, event_type, state, attempts, status, error, duration_ms, created_at, attempted_at, finished_at
from event_deliveries
where space_id = @space_id
  and subscription_id = @subscription_id
  and created_at >= @kept_after
order by created_at desc, id desc
limit sqlc.arg(max_rows)::integer;

-- name: GetEventDelivery :one
select id, event_type, state, attempts, status, error, duration_ms, created_at, attempted_at, finished_at
from event_deliveries
where space_id = @space_id
  and subscription_id = @subscription_id
  and id = @id;

-- name: NoteEventSubscriptionFailing :one
-- A call failed: the run of failures starts now unless it started before. Returns since when calls fail.
update event_subscriptions
set failing_since = coalesce(failing_since, now())
where space_id = @space_id
  and id = @id
returning failing_since::timestamptz as failing_since, disabled_at;

-- name: ClearEventSubscriptionFailing :exec
-- A call was delivered: the run of failures is over, and the timeouts in a row with it. Writes nothing when there was
-- none, nor for a subscription that is disabled: its failures say from when the resync after enabling it reaches back.
update event_subscriptions
set failing_since = null,
    timeouts      = 0,
    held_until    = null
where space_id = @space_id
  and id = @id
  and (failing_since is not null or timeouts > 0)
  and disabled_at is null;

-- name: SetEventSubscriptionTimeouts :exec
-- How many calls of a subscription timed out in a row, and until when none of its calls is made because of that, null
-- where they were too few. The caller holds the lock of the subscription (LockEventSubscriptionOfCall).
update event_subscriptions
set timeouts   = @timeouts,
    held_until = sqlc.narg(held_until)
where space_id = @space_id
  and id = @id;

-- name: TryHeldEventSubscription :execrows
-- Takes the one call that tries the address of a subscription again once its hold is over: until trying_until every
-- other call of it waits on. No row where another call tries it already, or an answer ended the hold meanwhile.
update event_subscriptions
set held_until = sqlc.arg(trying_until)::timestamptz
where space_id = @space_id
  and id = @id
  and held_until <= sqlc.arg(now)::timestamptz;

-- name: GetEventSubscriptionHold :one
-- Until when no call of a subscription is made, as it is now; null where its calls go again.
select held_until
from event_subscriptions
where space_id = @space_id
  and id = @id;

-- name: SpendEventDeliveryBudget :one
-- Counts one call against the minute of the Space and returns the minute with what it has used, this call included. A
-- new minute starts once the last one is over (window_start before minute_ago).
insert into event_delivery_budgets (space_id, window_start, used)
values (@space_id, @now, 1)
on conflict (space_id) do update
    set window_start = case
                           when event_delivery_budgets.window_start <= sqlc.arg(minute_ago)::timestamptz then excluded.window_start
                           else event_delivery_budgets.window_start end,
        used         = case
                           when event_delivery_budgets.window_start <= sqlc.arg(minute_ago)::timestamptz then 1
                           else event_delivery_budgets.used + 1 end
returning window_start, used;

-- name: AcknowledgeEventGap :exec
-- A resync that names the gap from gap_start to gap_end arrived: the gap its subscription noted is told, unless it
-- began before, or a pause after it began a new one. The resync of that pause names the gap from its beginning
-- (PauseEventSubscription), and clears it when it arrives.
update event_subscriptions
set gap_since = null
where space_id = @space_id
  and id = @id
  and gap_since >= sqlc.arg(gap_start)::timestamptz
  and (paused_until is null or paused_until <= sqlc.arg(gap_end)::timestamptz);

-- name: DisableFailingEventSubscription :one
-- Disables a subscription whose calls have failed since before failing_before, unless it is disabled already. Its
-- calls queued so far are of an earlier generation from then on, and its address may have missed what happened since
-- the first of those failures, or since the oldest call it is not made any more: one that waits, and one that failed
-- in this run of failures, queued before its first failure, if its row is kept still.
update event_subscriptions s
set disabled_at = now(),
    version     = version + 1,
    generation  = generation + 1,
    gap_since   = least(gap_since, failing_since,
                        (select min(d.created_at)
                         from event_deliveries d
                         where d.space_id = s.space_id
                           and d.subscription_id = s.id
                           and d.event_type <> 'test'
                           and (d.state = 'pending' or (d.state = 'failed' and d.attempted_at >= s.failing_since))))
where s.space_id = sqlc.arg(space_id)
  and s.id = sqlc.arg(id)
  and s.disabled_at is null
  and s.failing_since <= sqlc.arg(failing_before)
returning s.disabled_at::timestamptz as disabled_at;

-- name: GetDisabledEventSubscription :one
-- A subscription that was disabled at that moment and still is, with whom to tell.
select s.member_id, s.url, s.created_by
from event_subscriptions s
where s.space_id = @space_id
  and s.id = @id
  and s.disabled_at = @disabled_at;

-- name: ListEventSubscriptionNoticeRecipients :many
-- Who may learn that a subscription was disabled: the active owners of the Space and whoever created it, if they are
-- still an active person in it, each with their role and the language of their account. The caller leaves out a
-- creator who may no longer manage bots.
select m.id, m.role, m.role_id, sr.name as role_name, sr.permissions as role_permissions, a.locale
from memberships m
join accounts a on a.id = m.account_id
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.kind = 'person'
  and m.status = 'active'
  and (m.role = 'owner' or m.id = @created_by)
order by m.id;
