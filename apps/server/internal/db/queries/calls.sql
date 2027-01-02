-- Audio and video calls (specification 3.29). Whoever starts a call holds the lock of its conversation; whoever changes
-- a call afterwards (what the media server reports, its end) holds the lock of the call, and then that of its message.

-- name: CreateCall :one
insert into calls (space_id, id, conversation_id, message_id, started_by, started_with)
values (@space_id, @id, @conversation_id, @message_id, @started_by, @started_with)
returning *;

-- name: GetRunningCall :one
-- The call that runs in a conversation, if one does.
select *
from calls
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null;

-- name: GetCall :one
select *
from calls
where space_id = @space_id
  and id = @id;

-- name: HoldCall :one
-- A call somebody is about to join: its end waits until the transaction ends.
select *
from calls
where space_id = @space_id
  and id = @id
for share;

-- name: LockCall :one
-- A call for a change.
select *
from calls
where space_id = @space_id
  and id = @id
for update;

-- name: ListRunningCalls :many
-- The calls that run in the Space, or in one conversation of it: what a member who leaves is taken out of.
select *
from calls
where space_id = @space_id
  and ended_at is null
  and (sqlc.narg('conversation_id')::uuid is null or conversation_id = sqlc.narg('conversation_id'))
order by started_at, id;

-- name: LockCallsOfChannels :exec
-- The calls that run in channels which may be deleted, with private_only only those of private channels: they end with
-- the channel, and come before its members in the order of locks.
select l.id
from calls l
join conversations c on c.space_id = l.space_id and c.id = l.conversation_id
where l.space_id = @space_id
  and l.conversation_id = any (@channel_ids::uuid[])
  and l.ended_at is null
  and (not @private_only::boolean or c.kind = 'private')
order by l.id
for no key update of l;

-- name: LockJoinsOfChannels :exec
-- Which sessions joined these calls (LockCallsOfChannels), in the order in which nacho_end_call_joins locks them: they are
-- forgotten with the call, and whoever ends a session holds its joins before what else the person is signed in with.
select j.call_id, j.session_id
from call_joins j
join calls l on l.space_id = j.space_id and l.id = j.call_id
join conversations c on c.space_id = l.space_id and c.id = l.conversation_id
where j.space_id = @space_id
  and l.conversation_id = any (@channel_ids::uuid[])
  and l.ended_at is null
  and (not @private_only::boolean or c.kind = 'private')
order by j.call_id, j.session_id
for update of j;

-- name: EndCall :one
-- The end of a call: when the last person left, as far as the media server reported it, or @at when somebody is still
-- marked as present (a report that got lost) or nobody ever joined. Never before its start.
update calls c
set ended_at = greatest(c.started_at, case
    when exists (select 1 from call_participants p where p.space_id = c.space_id and p.call_id = c.id and p.present)
        then @at::timestamptz
    else coalesce((select max(p.changed_at) from call_participants p where p.space_id = c.space_id and p.call_id = c.id),
                  @at::timestamptz)
    end)
where c.space_id = @space_id
  and c.id = @id
  and c.ended_at is null
returning *;

-- name: LeaveEndedCall :exec
-- Whoever is still marked as present in an ended call left at its end.
update call_participants
set present = false, changed_at = @ended_at
where space_id = @space_id
  and call_id = @call_id
  and present;

-- name: NoteCallJoin :one
-- With which session a member is about to join a call, before the token is handed out that names the row returned. One
-- row per session and call: whoever joins again with the same session keeps it. Nothing if the session has ended
-- meanwhile; one that ends later waits for this and finds the row (nacho_end_call_joins).
insert into call_joins (space_id, call_id, session_id, member_id)
select @space_id, @call_id, s.id, @member_id
from sessions s
where s.id = @session_id
  and s.expires_at > now()
for key share of s
on conflict (space_id, call_id, session_id) do update
set member_id = excluded.member_id
returning id;

-- name: ListLiveCallJoins :many
-- Which of @ids, as tokens name them, belong to a session that has not ended.
select j.id
from call_joins j
join sessions s on s.id = j.session_id and s.expires_at > now()
where j.space_id = @space_id
  and j.call_id = @call_id
  and j.id = any (@ids::uuid[]);

-- name: ForgetCallJoins :exec
-- An ended call takes nobody in and nobody out any more: which sessions joined it is of no use. The rows are locked in
-- the order of their key, as nacho_end_call_joins does.
with held as (
    select c.space_id, c.call_id, c.session_id
    from call_joins c
    where c.space_id = @space_id
      and c.call_id = @call_id
    order by c.session_id
    for update
)
delete from call_joins j
using held h
where j.space_id = h.space_id
  and j.call_id = h.call_id
  and j.session_id = h.session_id;

-- name: EndCallJoins :many
-- After the deletion of sessions, in its transaction and in a statement of its own, so that it sees a join that the
-- deletion waited for: the running calls they had joined, in every Space (nacho_end_call_joins).
select space_id::uuid as space_id, conversation_id::uuid as conversation_id, call_id::uuid as call_id,
       member_id::uuid as member_id, join_id::uuid as join_id
from nacho_end_call_joins(@ended::uuid[]);

-- name: JoinCall :exec
-- Somebody joined, under a session of the media server: the first time adds them, every later time marks them as
-- present again.
insert into call_participants (space_id, call_id, member_id, session, present, joined_at, changed_at)
values (@space_id, @call_id, @member_id, @session, true, @at, @at)
on conflict (space_id, call_id, member_id) do update
set session = excluded.session, present = true, changed_at = excluded.changed_at;

-- name: LeaveCall :execrows
-- Somebody left: only the session they joined with last, so that the departure of a lost connection does not take out
-- the new one.
update call_participants
set present = false, changed_at = @at
where space_id = @space_id
  and call_id = @call_id
  and member_id = @member_id
  and session = @session
  and present;

-- name: ListCallParticipants :many
select *
from call_participants
where space_id = @space_id
  and call_id = @call_id
order by joined_at, member_id;

-- name: ListRunningCallsOfConversations :many
-- The calls that run in the conversations, with who is in each now, in the order they joined.
select c.id, c.conversation_id, c.message_id, c.started_at, c.ended_at, c.started_with,
       coalesce(array_agg(p.member_id order by p.joined_at, p.member_id) filter (where p.present), '{}')::uuid[] as present,
       count(p.member_id)::integer as people
from calls c
left join call_participants p on p.space_id = c.space_id and p.call_id = c.id
where c.space_id = @space_id
  and c.conversation_id = any (@conversation_ids::uuid[])
  and c.ended_at is null
group by c.space_id, c.id;

-- name: ListCallsOfMessages :many
-- The calls whose entries in the history the messages are, with how many people took part.
select c.id, c.conversation_id, c.message_id, c.started_at, c.ended_at, c.started_with,
       coalesce(array_agg(p.member_id order by p.joined_at, p.member_id) filter (where p.present), '{}')::uuid[] as present,
       count(p.member_id)::integer as people
from calls c
left join call_participants p on p.space_id = c.space_id and p.call_id = c.id
where c.space_id = @space_id
  and c.message_id = any (@message_ids::uuid[])
group by c.space_id, c.id;


-- name: ListActiveConversationMembersAmong :many
-- Who of @ids may be in a call of the conversation: an active person, not a bot, who belongs to it, in a Space that is
-- not deleted.
select cm.member_id
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
join spaces s on s.id = cm.space_id
where cm.space_id = @space_id
  and s.deleted_at is null
  and cm.conversation_id = @conversation_id
  and cm.member_id = any (@ids::uuid[])
  and m.status = 'active'
  and m.kind = 'person';
