-- name: ListSeen :many
-- What the members of direct messages have seen there, one row per participant: seen_seq is, for the reader, up to where
-- they have seen the conversation, and for everybody else the newest message of the reader among those they have seen, 0
-- without one. shares says who shows it at all; what somebody saw before they or the Space last switched it off counts
-- for nothing.
select cm.conversation_id, cm.member_id,
       coalesce(a.show_seen, false)::boolean as shares,
       (case when not coalesce(a.show_seen, false) or cm.seen_resets <> s.seen_resets + a.seen_resets then 0
             when cm.member_id = @reader_id then cm.seen_seq
             else coalesce((cm.seen_of ->> (@reader_id::uuid)::text)::bigint, 0) end)::bigint as seen_seq
from conversation_members cm
join spaces s on s.id = cm.space_id
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id and a.deleted_at is null
where cm.space_id = @space_id
  and cm.conversation_id = any(@conversation_ids::uuid[])
order by cm.conversation_id, cm.member_id;

-- name: LockSeen :one
-- Holds what the member has seen in a conversation until the transaction ends.
select seen_seq, seen_of, seen_resets
from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id
for update;

-- name: GetSeenResets :one
-- How often the member and the Space together have switched off that others see what was seen; no row while either of
-- them has it switched off.
select (s.seen_resets + a.seen_resets)::integer as resets
from memberships m
join spaces s on s.id = m.space_id and s.show_seen
join accounts a on a.id = m.account_id and a.show_seen and a.deleted_at is null
where m.space_id = @space_id
  and m.id = @member_id;

-- name: ListAuthorsSeen :many
-- Whose messages stand in the history between two places, the first left out: each author who takes part in the
-- conversation, but the reader, with the newest of theirs, and whether they are somebody who learns that it was seen. The
-- bot of a custom command answers in a conversation it does not belong to (3.10). A reply that was also sent to the
-- conversation stands in the history as well.
select h.author_id, max(case when h.thread_root_id is null then h.seq else h.conversation_seq end)::bigint as seq,
       (m.status = 'active' and coalesce(a.show_seen, false))::boolean as hears
from messages h
join conversation_members cm on cm.space_id = h.space_id and cm.conversation_id = h.conversation_id and cm.member_id = h.author_id
join memberships m on m.space_id = h.space_id and m.id = h.author_id
left join accounts a on a.id = m.account_id and a.deleted_at is null
where h.space_id = @space_id
  and h.conversation_id = @conversation_id
  and ((h.thread_root_id is null and h.seq > @after_seq::bigint and h.seq <= @until_seq::bigint)
    or (h.conversation_seq is not null and h.conversation_seq > @after_seq::bigint and h.conversation_seq <= @until_seq::bigint))
  and h.author_id <> @reader_id
group by h.author_id, m.status, a.show_seen
order by h.author_id;

-- name: NoteSeen :exec
-- seen names the newest message seen of each author since the last time (ListAuthorsSeen).
update conversation_members
set seen_seq    = @seen_seq,
    seen_of     = (case when seen_resets = @resets then seen_of else '{}'::jsonb end) || @seen::jsonb,
    seen_resets = @resets
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: LockDirectSeats :many
-- A batch of who belongs to the direct messages of the Space, or of only one member in theirs, in the order of the primary
-- key after the last one of the batch before. Locks also those who have seen nothing: a report under way is waited for.
select cm.conversation_id, cm.member_id
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.kind in ('dm', 'group_dm')
where cm.space_id = @space_id
  and (sqlc.narg('member_id')::uuid is null or cm.member_id = sqlc.narg('member_id'))
  and (cm.conversation_id, cm.member_id) > (@after_conversation::uuid, @after_member::uuid)
order by cm.conversation_id, cm.member_id
limit @max_rows
for update of cm;

-- name: ForgetSeen :many
-- Deletes what these members have seen in these conversations, as far as it no longer counts: they or the Space have
-- switched it off since, or their account is gone. The rows are locked (LockDirectSeats). seen_of says who had learned
-- of it.
update conversation_members cm
set seen_seq = 0,
    seen_of  = '{}'
from conversation_members before
where cm.space_id = @space_id
  and (cm.conversation_id, cm.member_id) in (select unnest(@conversation_ids::uuid[]), unnest(@member_ids::uuid[]))
  and cm.seen_seq > 0
  and before.space_id = cm.space_id
  and before.conversation_id = cm.conversation_id
  and before.member_id = cm.member_id
  and not exists (
      select 1
      from memberships m
      join spaces s on s.id = m.space_id
      join accounts a on a.id = m.account_id and a.deleted_at is null
      where m.space_id = cm.space_id
        and m.id = cm.member_id
        and cm.seen_resets = s.seen_resets + a.seen_resets)
returning cm.conversation_id, before.seen_of;

-- name: ListSeenAudience :many
-- Who in these direct messages sees what others have seen, without the member it is about, if any, and whether it is a
-- group.
select cm.conversation_id, cm.member_id, (c.kind = 'group_dm')::boolean as in_group
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.kind in ('dm', 'group_dm')
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id and m.status = 'active'
join accounts a on a.id = m.account_id and a.show_seen and a.deleted_at is null
where cm.space_id = @space_id
  and cm.conversation_id = any(@conversation_ids::uuid[])
  and cm.member_id is distinct from sqlc.narg('member_id')::uuid
order by cm.conversation_id, cm.member_id;
