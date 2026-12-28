-- name: ListKeywords :many
-- The member's own keywords in their order.
select normalized, keyword
from notification_keywords
where space_id = @space_id
  and member_id = @member_id
order by position;

-- name: AddKeywords :exec
-- The keywords of a member who has none, in the order of the lists; the caller holds the membership.
insert into notification_keywords (space_id, member_id, normalized, keyword, position)
select @space_id, @member_id, t.normalized, t.keyword, t.position
from (select unnest(@normalized::text[]) as normalized, unnest(@keywords::text[]) as keyword,
             generate_series(1, cardinality(@keywords::text[])) as position) t;

-- name: DeleteKeywordsOfMember :exec
-- For a new list, or because the member leaves the Space: the keywords go with the membership.
delete from notification_keywords
where space_id = @space_id
  and member_id = @member_id;

-- name: ListKeywordCandidates :many
-- Whom a message concerns because it says a word they listen for, except whoever wrote it: phrases are what the message
-- says, in the order it says it, and keyword is the first of them the member has among their words. The columns are
-- those of ListNotificationCandidates and, for a reply (root_id), of ListThreadNotificationCandidates, and so is the
-- paging. It starts from the phrases and not from the members: what it costs depends on the length of the message and on
-- who listens for its words, not on how many belong to the conversation.
select heard.member_id, heard.keyword, a.id as account_id, a.notify_push, a.notify_email, a.quiet, a.time_zone,
       (case when sqlc.narg('root_id')::uuid is null then cm.last_read_seq else coalesce(ts.last_read_seq, 0) end)::bigint as last_read_seq,
       coalesce(cm.notification_level, case when c.kind in ('dm', 'group_dm') then 'all' else 'mentions' end)::text as level,
       exists (select 1 from mentions x
               where x.space_id = cm.space_id and x.message_id = @message_id and x.member_id = cm.member_id) as named,
       (ts.member_id is not null)::boolean as follows,
       exists (select 1 from push_subscriptions p where p.account_id = a.id) as has_push
from (select distinct on (k.member_id) k.member_id, k.keyword
      from unnest(@phrases::text[]) with ordinality as said (phrase, place)
      join notification_keywords k on k.space_id = @space_id and k.normalized = said.phrase
      where k.member_id > @after_id
      order by k.member_id, said.place) heard
join conversation_members cm
  on cm.space_id = @space_id and cm.conversation_id = @conversation_id and cm.member_id = heard.member_id
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
join memberships ms on ms.space_id = cm.space_id and ms.id = cm.member_id and ms.status = 'active'
join accounts a on a.id = ms.account_id
left join thread_subscriptions ts
  on ts.space_id = cm.space_id and ts.root_id = sqlc.narg('root_id') and ts.member_id = cm.member_id
where cm.member_id <> @author_id
  and cm.notification_level is distinct from 'muted'
order by heard.member_id
limit @max_rows;
