-- name: ListActivity :many
-- What concerned the member since @since, the latest first: what they were notified about, each with its reason, and the
-- messages of theirs others reacted to, each once and with the time of its latest reaction (reaction). Nothing from a
-- conversation they left or muted. before_at and before_id are the last entry of the previous page. until holds the
-- pages of one walk together: a reaction that came after its first page moves no entry past those that follow. kinds
-- names the kinds listed, empty for all of them. unread is as in own_notifications; a reaction has no read state, so
-- unread_only leaves them out. A reminder is not listed: the member set it themselves (3.31).
-- The notifications come in the order of their index, up to a page. The reactions to all messages of the member since
-- then are read from theirs: one entry is only known once all its reactions are. They are put in order before their
-- messages are looked up, so that a page looks up a page of them. Reactions that came with an import are no news.
select listed.kind::text as kind, listed.at::timestamptz as at, listed.unread::boolean as unread, sqlc.embed(m)
from (
    (select n.message_id, n.kind, n.created_at as at, state.unread
     from notifications n
     join messages msg on msg.space_id = n.space_id and msg.id = n.message_id and msg.deleted_at is null
     join conversations c on c.space_id = n.space_id and c.id = n.conversation_id and c.deleted_at is null
     join conversation_members cm
       on cm.space_id = n.space_id and cm.conversation_id = n.conversation_id and cm.member_id = n.member_id
      and cm.notification_level is distinct from 'muted'
     left join thread_subscriptions ts
       on ts.space_id = n.space_id and ts.root_id = n.thread_root_id and ts.member_id = n.member_id
     cross join lateral (
         select case when n.thread_root_id is null then n.seq > cm.last_read_seq
                     when ts.root_id is not null then n.seq > ts.last_read_seq
                     else n.not_following end as unread
     ) state
     where n.space_id = @space_id
       and n.member_id = @member_id
       and not n.reminder
       and n.created_at >= @since::timestamptz
       and (n.created_at, n.message_id) < (@before_at::timestamptz, @before_id::uuid)
       and (cardinality(@kinds::text[]) = 0 or n.kind = any (@kinds::text[]))
       and (not @unread_only::boolean or state.unread)
     order by n.created_at desc, n.message_id desc
     limit @max_rows)
    union all
    (select g.message_id, 'reaction', g.at, false
     from (
         select r.message_id, max(r.created_at) as at
         from reactions r
         where r.space_id = @space_id
           and r.message_author_id = @member_id::uuid
           and r.member_id <> @member_id
           and r.created_at >= @since::timestamptz
           and r.created_at <= @until::timestamptz
           and (cardinality(@kinds::text[]) = 0 or 'reaction' = any (@kinds::text[]))
           and not @unread_only::boolean
         group by r.message_id
         order by at desc, r.message_id desc
     ) g
     join messages msg on msg.space_id = @space_id and msg.id = g.message_id and msg.deleted_at is null
     join conversations c on c.space_id = msg.space_id and c.id = msg.conversation_id and c.deleted_at is null
     join conversation_members cm
       on cm.space_id = msg.space_id and cm.conversation_id = msg.conversation_id and cm.member_id = @member_id
      and cm.notification_level is distinct from 'muted'
     where (g.at, g.message_id) < (@before_at::timestamptz, @before_id::uuid)
       and (c.imported_at is null or g.at > c.imported_at)
     order by g.at desc, g.message_id desc
     limit @max_rows)
) listed
join messages m on m.space_id = @space_id and m.id = listed.message_id
order by listed.at desc, listed.message_id desc
limit @max_rows;

-- name: ListReactorsOfOwnMessages :many
-- Per message of the member: who else reacted to it in the same span as in ListActivity, whoever did so last first, up to
-- max_members of them, and how many there are.
select x.message_id, x.members::bigint as members, m.id, m.status, m.kind, m.role,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space
from (
    select r.message_id, r.member_id, count(*) over (partition by r.message_id) as members,
           row_number() over (partition by r.message_id order by max(r.created_at) desc, r.member_id) as nth
    from reactions r
    where r.space_id = @space_id
      and r.message_id = any (@message_ids::uuid[])
      and r.member_id <> @member_id
      and r.created_at >= @since::timestamptz
      and r.created_at <= @until::timestamptz
      and r.created_at > coalesce((select c.imported_at from messages msg
                                   join conversations c on c.space_id = msg.space_id and c.id = msg.conversation_id
                                   where msg.space_id = r.space_id and msg.id = r.message_id), '-infinity')
    group by r.message_id, r.member_id
) x
join memberships m on m.space_id = @space_id and m.id = x.member_id
left join accounts a on a.id = m.account_id
where x.nth <= @max_members::bigint
order by x.message_id, x.nth;

-- name: ListEmojiOnOwnMessages :many
-- Per message of the member: with which emoji those of ListReactorsOfOwnMessages reacted, in the order in which they
-- first did. Two spellings of an emoji are one, as in SummarizeReactions.
select r.message_id, (array_agg(r.emoji order by r.created_at, r.emoji))[1]::text as emoji
from reactions r
where r.space_id = @space_id
  and r.message_id = any (@message_ids::uuid[])
  and r.member_id <> @member_id
  and r.created_at >= @since::timestamptz
  and r.created_at <= @until::timestamptz
  and r.created_at > coalesce((select c.imported_at from messages msg
                               join conversations c on c.space_id = msg.space_id and c.id = msg.conversation_id
                               where msg.space_id = r.space_id and msg.id = r.message_id), '-infinity')
group by r.message_id, coalesce(r.emoji_key, nacho_emoji_key(r.emoji))
order by r.message_id, min(r.created_at), coalesce(r.emoji_key, nacho_emoji_key(r.emoji));

-- name: CountUnreadMentionsInActivity :one
-- How many entries ListActivity would have for unread mentions, counted up to max_rows.
select count(*)
from (
    select 1
    from own_notifications n
    where n.space_id = @space_id
      and n.member_id = @member_id
      and n.kind = 'mention'
      and n.created_at >= @since::timestamptz
    limit @max_rows
) counted;

-- name: SetActivityVisited :one
-- The member has seen their activity up to @visited_at: never back, and not into the future. Whoever is removed while this
-- waits for the row is no longer active then, and keeps nothing (ForgetActivityVisited).
update memberships
set activity_visited_at = greatest(activity_visited_at, least(@visited_at::timestamptz, now()))
where space_id = @space_id
  and id = @id
  and status = 'active'
returning activity_visited_at;

-- name: GetActivityVisited :one
-- Up to where the member has seen their activity; empty before the first visit.
select activity_visited_at from memberships
where space_id = @space_id
  and id = @id;

-- name: ForgetActivityVisited :exec
-- The member leaves the Space or deletes their account: when they last looked at their activity goes as well.
update memberships
set activity_visited_at = null
where space_id = @space_id
  and id = @id
  and activity_visited_at is not null;
