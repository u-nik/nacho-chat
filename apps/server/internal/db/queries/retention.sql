-- name: SetSpaceRetention :one
-- The periods of the Space (specification 3.35). The caller holds the Space and has worked out what applies until when.
update spaces
set channel_retention_days        = sqlc.narg('channel_days'),
    channel_retention_before_days = sqlc.narg('channel_before_days'),
    channel_retention_from        = sqlc.narg('channel_from'),
    direct_retention_days         = sqlc.narg('direct_days'),
    direct_retention_before_days  = sqlc.narg('direct_before_days'),
    direct_retention_from         = sqlc.narg('direct_from'),
    version                       = version + 1,
    updated_at                    = now()
where id = @id
  and version = @version
returning *;

-- name: LockChannelForRetention :one
-- A channel for a change of its period by an owner, whether or not they belong to it. Nothing that was said there is read.
select version, retention_own, retention_days, retention_before_own, retention_before_days, retention_from
from conversations
where space_id = @space_id
  and id = @id
  and kind in ('public', 'private')
  and deleted_at is null
for update;

-- name: ChannelExists :one
-- Whether the Space has this channel, for an owner who may not belong to it.
select exists (select 1
               from conversations
               where space_id = @space_id
                 and id = @id
                 and kind in ('public', 'private')
                 and deleted_at is null);

-- name: SetConversationRetention :one
update conversations
set retention_own         = @own,
    retention_days        = sqlc.narg('days'),
    retention_before_own  = @before_own,
    retention_before_days = sqlc.narg('before_days'),
    retention_from        = sqlc.narg('starts_at'),
    version               = version + 1,
    updated_at            = now()
where space_id = @space_id
  and id = @id
returning kind, version;

-- name: CountMessagesOfSpaceBefore :one
-- How many messages a period of the Space would delete: those said up to said_until in the channels, or the direct
-- messages, that follow it, without the ones somebody has deleted. It stops counting at max_rows.
select count(*)
from (select 1
      from conversations c
      cross join lateral (
          select 1
          from messages m
          where m.space_id = c.space_id
            and m.conversation_id = c.id
            and m.expired_at is null
            and m.created_at <= @said_until
            and m.deleted_at is null
          limit @max_rows) due
      where c.space_id = @space_id
        and c.deleted_at is null
        and not c.retention_own
        and (c.kind in ('public', 'private')) = @channels::boolean
      limit @max_rows) counted;

-- name: CountMessagesOfConversationBefore :one
-- As CountMessagesOfSpaceBefore, for a period of one channel.
select count(*)
from (select 1
      from messages m
      where m.space_id = @space_id
        and m.conversation_id = @conversation_id
        and m.expired_at is null
        and m.created_at <= @said_until
        and m.deleted_at is null
      limit @max_rows) counted;

-- name: SpacesWithExpiredMessages :many
-- Across all Spaces; the schema answers this through a function of its own.
select nacho_spaces_with_expired_messages(@after_id, @max_rows)::uuid as id;

-- name: RetentionDelay :one
select nacho_retention_delay()::double precision as seconds;

-- name: ListConversationsWithExpiredMessages :many
-- The conversations of a Space in which something is due, as in nacho_spaces_with_expired_messages.
select p.conversation_id
from conversation_periods p
where p.space_id = @space_id
  and p.conversation_id > @after_id
  and ((p.days is not null
        and exists (select 1
                    from messages m
                    where m.space_id = p.space_id
                      and m.conversation_id = p.conversation_id
                      and m.expired_at is null
                      and m.created_at <= now() - p.days * interval '24 hours'))
       or exists (select 1
                  from messages m
                  where m.space_id = p.space_id
                    and m.conversation_id = p.conversation_id
                    and m.expired_at is not null
                    and not exists (select 1 from messages r where r.space_id = m.space_id and r.thread_root_id = m.id)
                    and not exists (select 1 from scheduled_messages w where w.space_id = m.space_id and w.thread_root_id = m.id)))
order by p.conversation_id
limit @max_rows;

-- name: GetConversationCutoff :one
-- Up to which moment the messages of a conversation are due now; null keeps them. The caller holds the conversation.
select (now() - p.days * interval '24 hours')::timestamptz as said_until
from conversation_periods p
where p.space_id = @space_id
  and p.conversation_id = @conversation_id
  and p.days is not null;

-- name: ListExpiredMessages :many
-- The messages of a conversation whose period is over, the oldest first, replies among them. The entry of a call that
-- still runs waits for its end. after_at and after_id are the last message of the batch before.
select m.id, m.thread_root_id, m.created_at
from messages m
where m.space_id = @space_id
  and m.conversation_id = @conversation_id
  and m.expired_at is null
  and m.created_at <= @said_until
  and (m.created_at, m.id) > (@after_at::timestamptz, @after_id::uuid)
  and not exists (select 1 from calls c where c.space_id = m.space_id and c.message_id = m.id and c.ended_at is null)
order by m.created_at, m.id
limit @max_rows;

-- name: ListIdlePlaceholders :many
-- The placeholders retention has left that nothing needs any more: no reply is there, and none is scheduled.
select m.id
from messages m
where m.space_id = @space_id
  and m.conversation_id = @conversation_id
  and m.expired_at is not null
  and not exists (select 1 from messages r where r.space_id = m.space_id and r.thread_root_id = m.id)
  and not exists (select 1 from scheduled_messages w where w.space_id = m.space_id and w.thread_root_id = m.id)
order by m.id
limit @max_rows;

-- name: ListForwardedAmong :many
-- Which of these messages another one carries a copy of, in the order of their IDs.
select distinct f.original_id::uuid as id
from message_forwards f
where f.space_id = @space_id
  and f.original_id = any (@ids::uuid[])
  and f.cleared_at is null
order by 1;

-- name: DeleteCallsOfMessages :exec
-- The records of the calls whose entries go; who was in them goes along. The caller holds the conversation, and not yet
-- the messages, which come after their calls in the order of locks.
delete from calls d
where d.space_id = @space_id
  and d.id in (select l.id
               from calls l
               where l.space_id = @space_id
                 and l.message_id = any (@message_ids::uuid[])
               order by l.id
               for update);

-- name: DeleteActionsOfMessages :many
-- The buttons of messages that go, with what waits for a choice; the messages are held.
with held as (
    select a.message_id
    from message_actions a
    where a.space_id = @space_id
      and a.message_id = any (@message_ids::uuid[])
    order by a.message_id
    for update)
delete from message_actions a
using held
where a.space_id = @space_id
  and a.message_id = held.message_id
returning a.message_id, a.state, a.job_id;

-- name: DeleteSavedOfMessages :many
-- As DeleteSavedMessagesOfMessage, for several.
with held as (
    select s.member_id, s.message_id
    from saved_messages s
    where s.space_id = @space_id
      and s.message_id = any (@message_ids::uuid[])
    order by s.member_id, s.message_id
    for update)
delete from saved_messages d
using held
where d.space_id = @space_id
  and d.member_id = held.member_id
  and d.message_id = held.message_id
returning d.*;

-- name: ListThreadsOver :many
-- Of these messages those that go without a placeholder once the given replies are gone: they are due or have been a
-- placeholder of retention until now, no other reply is there, and none is scheduled. A reply would go with its message,
-- so what counts is what is there and no number. An empty list of replies arrives as null, with which every thread would
-- be over. The messages are held.
select m.id
from messages m
where m.space_id = @space_id
  and m.id = any (@ids::uuid[])
  and (m.expired_at is not null or m.id = any (@due::uuid[]))
  and not exists (select 1
                  from messages r
                  where r.space_id = m.space_id
                    and r.thread_root_id = m.id
                    and r.id <> all (coalesce(@replies::uuid[], '{}')))
  and not exists (select 1 from scheduled_messages w where w.space_id = m.space_id and w.thread_root_id = m.id)
order by m.id;

-- name: DeleteSubscriptionsOfThreads :exec
-- Nobody follows a thread that is gone.
delete from thread_subscriptions d
where d.space_id = @space_id
  and (d.root_id, d.member_id) in (select l.root_id, l.member_id
                                   from thread_subscriptions l
                                   where l.space_id = @space_id
                                     and l.root_id = any (@root_ids::uuid[])
                                   order by l.root_id, l.member_id
                                   for update);

-- name: ExpireMessages :exec
-- The text goes as with MarkMessageDeleted, and so does what a message of a webhook or a workflow called itself.
update messages
set body                      = '',
    via                       = null,
    label_name                = null,
    label_emoji               = null,
    priority                  = null,
    acknowledgement_requested = false,
    deleted_at                = coalesce(deleted_at, now()),
    expired_at                = now(),
    revision                  = revision + 1
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ClearExpiredMessages :exec
-- What hung on messages that stay as placeholders. The messages are held, and nobody locks these rows without them.
with forwards as (
    delete from message_forwards x where x.space_id = @space_id and x.message_id = any (@ids::uuid[])),
named as (
    delete from mentions x where x.space_id = @space_id and x.message_id = any (@ids::uuid[])),
reacted as (
    delete from reactions x where x.space_id = @space_id and x.message_id = any (@ids::uuid[])),
acknowledged as (
    delete from message_acknowledgements x where x.space_id = @space_id and x.message_id = any (@ids::uuid[])),
pinned as (
    delete from pinned_messages x where x.space_id = @space_id and x.message_id = any (@ids::uuid[]))
delete from message_search x where x.space_id = @space_id and x.message_id = any (@ids::uuid[]);

-- name: DeleteNotificationsOfMessages :exec
-- As DeleteNotificationsOfMessage, for several.
delete from notifications d
where d.space_id = @space_id
  and (d.member_id, d.message_id, d.reminder) in (select l.member_id, l.message_id, l.reminder
                                                  from notifications l
                                                  where l.space_id = @space_id
                                                    and l.message_id = any (@message_ids::uuid[])
                                                  order by l.member_id, l.message_id, l.reminder
                                                  for update);

-- name: SettleThreads :exec
-- What messages say about their threads once replies are gone: removed[i] of those to root_ids[i]. The messages are held.
update messages m
set reply_count       = greatest(m.reply_count - gone.removed, 0),
    reply_authors     = array(select l.author_id
                              from (select r.author_id, max(r.seq) as latest
                                    from messages r
                                    where r.space_id = m.space_id and r.thread_root_id = m.id
                                    group by r.author_id
                                    order by latest desc
                                    limit 5) l
                              order by l.latest desc),
    expired_reply_seq = coalesce((select min(r.seq) - 1
                                  from messages r
                                  where r.space_id = m.space_id and r.thread_root_id = m.id), m.last_reply_seq),
    revision          = m.revision + 1
from (select unnest(@root_ids::uuid[]) as id, unnest(@removed::integer[]) as removed) gone
where m.space_id = @space_id
  and m.id = any (@root_ids::uuid[])
  and m.id = gone.id;

-- name: NoteExpiry :one
-- How far retention has come in a conversation the caller holds: everything said up to said_until is gone, or stays as
-- a placeholder. The place is the one before the first message that is left.
update conversations c
set expired_seq    = greatest(c.expired_seq, least(
        coalesce((select m.seq - 1
                  from messages m
                  where m.space_id = c.space_id and m.conversation_id = c.id and m.thread_root_id is null
                    and m.seq > c.expired_seq and m.expired_at is null
                  order by m.seq
                  limit 1), c.last_seq),
        coalesce((select m.conversation_seq - 1
                  from messages m
                  where m.space_id = c.space_id and m.conversation_id = c.id and m.conversation_seq is not null
                    and m.conversation_seq > c.expired_seq
                  order by m.conversation_seq
                  limit 1), c.last_seq))),
    expired_before = greatest(c.expired_before, @said_until::timestamptz)
where c.space_id = @space_id
  and c.id = @id
returning c.expired_seq, c.expired_before;
