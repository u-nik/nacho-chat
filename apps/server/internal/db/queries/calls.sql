-- Audio and video calls (specification 3.29). Whoever starts a call holds the lock of its conversation; whoever changes
-- a call afterwards (what the media server reports, its end) holds the lock of the call, and then that of its message.

-- name: CreateCall :one
insert into calls (space_id, id, conversation_id, message_id, started_by)
values (@space_id, @id, @conversation_id, @message_id, @started_by)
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

-- name: CountPresentInCall :one
select count(*)
from call_participants
where space_id = @space_id
  and call_id = @call_id
  and present;

-- name: ListRunningCallsOfConversations :many
-- The calls that run in the conversations, with who is in each now, in the order they joined.
select c.id, c.conversation_id, c.message_id, c.started_at, c.ended_at,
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
select c.id, c.conversation_id, c.message_id, c.started_at, c.ended_at,
       coalesce(array_agg(p.member_id order by p.joined_at, p.member_id) filter (where p.present), '{}')::uuid[] as present,
       count(p.member_id)::integer as people
from calls c
left join call_participants p on p.space_id = c.space_id and p.call_id = c.id
where c.space_id = @space_id
  and c.message_id = any (@message_ids::uuid[])
group by c.space_id, c.id;

-- name: IsActiveConversationMember :one
-- Whether somebody may be in a call of the conversation: an active person, not a bot, who belongs to it.
select exists (
    select 1
    from conversation_members cm
    join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
    where cm.space_id = @space_id
      and cm.conversation_id = @conversation_id
      and cm.member_id = @member_id
      and m.status = 'active'
      and m.kind = 'person'
);

-- name: ListActiveConversationMembersAmong :many
-- Who of @ids may be in a call of the conversation (IsActiveConversationMember).
select cm.member_id
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id = any (@ids::uuid[])
  and m.status = 'active'
  and m.kind = 'person';
