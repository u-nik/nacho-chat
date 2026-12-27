-- name: SetNotificationLevel :execrows
-- How loud the conversation is for the member; empty means the default for its kind.
update conversation_members
set notification_level = sqlc.narg('level')
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: GetMessageByID :one
select *
from messages
where space_id = @space_id
  and id = @id;

-- name: ListNotificationCandidates :many
-- Whom a message in the message history concerns, except whoever wrote it: who wants to hear everything in the
-- conversation, whom it names and, when it addresses everyone (everyone), each member for whom it is not
-- muted. level is the level of the member, named whether the message names it. Paged by member; after_id is
-- the last one of the previous page. named_only only lets through whom the message names: they get their turn
-- first, so that the limit of the job hits none of them. last_read_seq says whether the member has read it.
select cm.member_id, a.id as account_id, a.notify_push, a.notify_email, a.quiet, a.time_zone, cm.last_read_seq,
       coalesce(cm.notification_level, case when c.kind in ('dm', 'group_dm') then 'all' else 'mentions' end)::text as level,
       exists (select 1 from mentions x
               where x.space_id = cm.space_id and x.message_id = @message_id and x.member_id = cm.member_id) as named,
       exists (select 1 from push_subscriptions p where p.account_id = a.id) as has_push
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
join memberships ms on ms.space_id = cm.space_id and ms.id = cm.member_id and ms.status = 'active'
join accounts a on a.id = ms.account_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id <> @author_id
  and cm.member_id > @after_id
  and cm.notification_level is distinct from 'muted'
  and case when @named_only::boolean
           then cm.member_id in (select x.member_id from mentions x
                                 where x.space_id = @space_id and x.message_id = @message_id)
           else coalesce(cm.notification_level, case when c.kind in ('dm', 'group_dm') then 'all' else 'mentions' end) = 'all'
                or @everyone::boolean
                or exists (select 1 from mentions x
                           where x.space_id = cm.space_id and x.message_id = @message_id and x.member_id = cm.member_id)
      end
order by cm.member_id
limit @max_rows;

-- name: ListThreadNotificationCandidates :many
-- Whom a reply concerns, except whoever wrote it: who follows the thread, and whom the reply mentions, as long as
-- they still belong to its conversation and have not muted it. Whoever a reply names already follows the thread
-- (3.8); whom it mentions through a group does not (follows is false), and the notification counts as unread
-- until they read the thread (3.14). named_only only lets those through whom it mentions. last_read_seq is the
-- read state of the member in the thread, 0 for whoever does not follow it.
select cm.member_id, a.id as account_id, a.notify_push, a.notify_email, a.quiet, a.time_zone,
       coalesce((select ts.last_read_seq from thread_subscriptions ts
                 where ts.space_id = cm.space_id and ts.root_id = @root_id and ts.member_id = cm.member_id),
                0)::bigint as last_read_seq,
       exists (select 1 from mentions x
               where x.space_id = cm.space_id and x.message_id = @message_id and x.member_id = cm.member_id) as named,
       exists (select 1 from thread_subscriptions ts
               where ts.space_id = cm.space_id and ts.root_id = @root_id and ts.member_id = cm.member_id) as follows,
       exists (select 1 from push_subscriptions p where p.account_id = a.id) as has_push
from (select ts.member_id
      from thread_subscriptions ts
      where ts.space_id = @space_id
        and ts.root_id = @root_id
      union
      select x.member_id
      from mentions x
      where x.space_id = @space_id
        and x.message_id = @message_id
        and x.member_id is not null) concerned
join conversation_members cm
  on cm.space_id = @space_id and cm.conversation_id = @conversation_id and cm.member_id = concerned.member_id
join memberships ms on ms.space_id = cm.space_id and ms.id = cm.member_id and ms.status = 'active'
join accounts a on a.id = ms.account_id
where cm.member_id <> @author_id
  and cm.member_id > @after_id
  and cm.notification_level is distinct from 'muted'
  and (not @named_only::boolean
       or cm.member_id in (select x.member_id from mentions x
                           where x.space_id = @space_id and x.message_id = @message_id))
order by cm.member_id
limit @max_rows;

-- name: HoldConversation :one
-- Holds the conversation and shows whether it still exists. Whoever reads in it or refers to it gets past
-- this; whoever locks it with for update, like sending, waits until this short transaction ends, and the other
-- way round. Rows that refer to it thus get their locks in the order in which every transaction locks.
select id
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is null
for key share;

-- name: HoldMessage :one
-- Like HoldConversation, for the message; nothing if it has been deleted in the meantime. Its text tells
-- whether it has been edited since the members were read.
select id, body
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id
  and deleted_at is null
for key share;

-- name: AddNotifications :many
-- One row per member for the message, each with the reason at the same place of the lists; not_following marks a
-- reply's notification for members who do not follow its thread (ListThreadNotificationCandidates), keywords holds the
-- word that is the reason, empty for any other. Whoever already has one is skipped by the query and not returned: this
-- way a repeated job triggers nothing twice. Whoever has left or muted the conversation in the meantime gets none. In a
-- fixed order, so that two runs for the same message do not wait for each other.
-- Whoever leaves the Space remains a participant of their direct messages; only the membership shows that they
-- are leaving. The query holds it with for share: whoever is removing the member right now locks it with
-- for no key update and deletes their notifications (ForgetMember). If the removal comes first, the query
-- waits and then sees that the member is no longer active; if the query comes first, the removal waits and
-- also deletes what the query created. Several memberships are held in the order of their IDs, as everywhere,
-- and therefore all of them by one statement.
with addressed as (
    select m.id
    from memberships m
    join conversation_members cm on cm.space_id = m.space_id and cm.member_id = m.id
    where m.space_id = @space_id
      and m.id = any (@member_ids::uuid[])
      and m.status = 'active'
      and cm.conversation_id = @conversation_id
      and cm.notification_level is distinct from 'muted'
    order by m.id
    for share of m
)
insert into notifications (space_id, member_id, message_id, conversation_id, kind, thread_root_id, seq, mail_pending,
                           not_following, keyword)
select @space_id, a.id, @message_id, @conversation_id, t.kind, sqlc.narg('thread_root_id'), @seq, t.mail_pending,
       t.not_following, nullif(t.keyword, '')
from addressed a
join (select unnest(@member_ids::uuid[]) as member_id, unnest(@kinds::text[]) as kind,
             unnest(@mail_pending::boolean[]) as mail_pending, unnest(@not_following::boolean[]) as not_following,
             unnest(@keywords::text[]) as keyword) t
     on t.member_id = a.id
order by a.id
on conflict do nothing
returning member_id;

-- name: GetThreadNotice :one
-- The latest reply of the thread that notified the member, who does not follow it, through a group or a keyword and that
-- they have not read: 0 if there is none (replies count from 1).
select coalesce(max(seq), 0)::bigint as notice_seq
from notifications
where space_id = @space_id
  and member_id = @member_id
  and thread_root_id = @root_id
  and not_following;

-- name: GetFirstThreadNotice :one
-- The earliest reply that GetThreadNotice would count: 0 if there is none.
select coalesce(min(seq), 0)::bigint as notice_seq
from notifications
where space_id = @space_id
  and member_id = @member_id
  and thread_root_id = @root_id
  and not_following;

-- name: SettleThreadNotices :execrows
-- The member has read the thread up to seq without following it: what notified them there through a group or a keyword
-- is read. Unfollowing passes a seq beyond every reply: what came before following is read as well. The row stays,
-- without its mark, as every other notification does once its message is read: the activity lists it (ListActivity).
update notifications d
set not_following = false
where d.space_id = @space_id
  and d.member_id = @member_id
  and not d.reminder
  and d.message_id in (select l.message_id
                       from notifications l
                       where l.space_id = @space_id
                         and l.member_id = @member_id
                         and l.thread_root_id = @root_id
                         and l.not_following
                         and not l.reminder
                         and l.seq <= @seq
                       order by l.message_id, l.reminder
                       for no key update);

-- name: ListThreadNoticesOfMember :many
-- What notified the member in threads they do not follow, through a group or a keyword, and is unread: in the Space, or
-- with conversation_ids in these conversations. In a thread they have followed since, the read state of following counts.
select n.message_id
from notifications n
where n.space_id = @space_id
  and n.member_id = @member_id
  and n.not_following
  and (@everything::boolean or n.conversation_id = any (@conversation_ids::uuid[]))
  and not exists (select
                  from thread_subscriptions ts
                  where ts.space_id = n.space_id
                    and ts.root_id = n.thread_root_id
                    and ts.member_id = n.member_id)
order by n.message_id;

-- name: SettleNotices :exec
-- The member has read these messages, which notified them in threads they do not follow. The rows stay without their
-- mark, as with SettleThreadNotices. A reminder of one is left alone.
update notifications d
set not_following = false
where d.space_id = @space_id
  and d.member_id = @member_id
  and not d.reminder
  and d.message_id in (select l.message_id
                       from notifications l
                       where l.space_id = @space_id
                         and l.member_id = @member_id
                         and l.message_id = any (@message_ids::uuid[])
                         and l.not_following
                         and not l.reminder
                       order by l.message_id, l.reminder
                       for no key update);

-- name: DeleteNotificationsOfMessage :exec
delete from notifications d
where d.space_id = @space_id
  and d.message_id = @message_id
  and d.member_id in (select l.member_id
                      from notifications l
                      where l.space_id = @space_id
                        and l.message_id = @message_id
                      order by l.member_id, l.reminder
                      for update);

-- name: ListKeywordsNotifiedAbout :many
-- The keywords that notified members of a message, each once, as they typed them.
select distinct keyword::text as keyword
from notifications
where space_id = @space_id
  and message_id = @message_id
  and kind = 'keyword'
  and not reminder;

-- name: SettleNotificationsAfterEdit :exec
-- After an edit, for whom the message mentioned and now no longer names (named_ids are those it names), and for whose
-- keyword it no longer says (gone, as they typed it): a notification that only this gave them goes, one that another
-- reason still gives them takes that reason (3.14). The reasons are those of the job that notifies: a reply concerns
-- whoever follows its thread, and then whoever listens for a word it says; a message of the history whoever it still
-- addresses with everyone (everyone), who listens for a word, and whoever wants to hear everything in the conversation. A
-- reply that was also sent to the conversation concerns those first, and then whoever follows its thread: the
-- notification then moves to its place there. Whom a word notified and the message now names has a mention instead.
-- everyone counts only for whom the message mentioned: it reached the others already if it was to, and an edit that adds
-- it notifies nobody. mentions_dropped says whether the edit took out a mention; without that only the words can have
-- changed something. A notification whose word is still there is not touched, also if the member has given up the word
-- since. phrases are what the text says now (ListKeywordCandidates).
-- heard and settled are one value each, an object by member, and not joined row by row: PostgreSQL expects few
-- notifications of a message and would compare each with every other, which takes many seconds for one that thousands
-- heard of.
with heard as (
    select coalesce(jsonb_object_agg(w.member_id, w.keyword), '{}')::jsonb as words
    from (select distinct on (k.member_id) k.member_id, k.keyword
          from unnest(@phrases::text[]) with ordinality as said (phrase, place)
          join notification_keywords k on k.space_id = @space_id and k.normalized = said.phrase
          order by k.member_id, said.place) w
),
left_over as (
    select n.member_id,
           case
               when n.member_id = any (@named_ids::uuid[]) then 'mention'
               when n.thread_root_id is not null then
                   case when exists (select 1
                                     from thread_subscriptions ts
                                     where ts.space_id = n.space_id
                                       and ts.root_id = n.thread_root_id
                                       and ts.member_id = n.member_id)
                        then 'thread'
                        when jsonb_exists((select words from heard), n.member_id::text) then 'keyword' end
               when n.kind = 'mention' and @everyone::boolean then 'mention'
               when c.kind in ('dm', 'group_dm') and coalesce(cm.notification_level, 'all') = 'all' then 'direct'
               when jsonb_exists((select words from heard), n.member_id::text) then 'keyword'
               when cm.notification_level = 'all' then 'message'
               when exists (select 1
                            from thread_subscriptions ts
                            where ts.space_id = n.space_id
                              and ts.root_id = msg.thread_root_id
                              and ts.member_id = n.member_id)
                   then 'thread'
           end as reason
    from notifications n
    join messages msg on msg.space_id = n.space_id and msg.id = n.message_id
    join conversations c on c.space_id = n.space_id and c.id = n.conversation_id
    left join conversation_members cm
      on cm.space_id = n.space_id and cm.conversation_id = n.conversation_id and cm.member_id = n.member_id
    where n.space_id = @space_id
      and n.message_id = @message_id
      and ((n.kind = 'keyword' and (n.keyword = any (@gone::text[]) or n.member_id = any (@named_ids::uuid[])))
           or (n.kind = 'mention' and @mentions_dropped::boolean and not (n.member_id = any (@named_ids::uuid[]))))
      and not n.reminder
    order by n.member_id, n.reminder
    for update of n
),
settled as (
    select coalesce(jsonb_object_agg(l.member_id, l.reason), '{}')::jsonb as reasons
    from left_over l
),
dropped as (
    delete from notifications n
    where n.space_id = @space_id
      and n.message_id = @message_id
      and not n.reminder
      and jsonb_exists((select reasons from settled), n.member_id::text)
      and (select reasons from settled) ->> n.member_id::text is null
)
update notifications n
set kind           = (select reasons from settled) ->> n.member_id::text,
    keyword        = case when (select reasons from settled) ->> n.member_id::text = 'keyword'
                          then (select words from heard) ->> n.member_id::text end,
    thread_root_id = case when (select reasons from settled) ->> n.member_id::text = 'thread'
                          then msg.thread_root_id else n.thread_root_id end,
    seq            = case when (select reasons from settled) ->> n.member_id::text = 'thread' then msg.seq else n.seq end
from messages msg
where msg.space_id = n.space_id
  and msg.id = n.message_id
  and n.space_id = @space_id
  and n.message_id = @message_id
  and not n.reminder
  and ((select reasons from settled) ->> n.member_id::text <> n.kind
       or (select reasons from settled) ->> n.member_id::text = 'keyword');

-- name: GetNotification :one
-- What the message itself notified the member about; the reminder beside it is GetReminderNotification.
select kind, conversation_id, thread_root_id, seq, created_at, coalesce(keyword, '')::text as keyword
from notifications
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id
  and not reminder;

-- name: ListOwnNotifications :many
-- What the account of the transaction was notified about and which of it it has not read, across all its
-- Spaces, the newest notification first: ordered by when it was created, not by the message. An older
-- message can get its notification later than a newer one.
-- before_at and before_id are the last entry of the previous page; kinds names the kinds listed, empty for
-- all of them.
select space_id, conversation_id, message_id, kind, created_at
from own_notifications
where (created_at, message_id) < (@before_at::timestamptz, @before_id::uuid)
  and (coalesce(cardinality(@kinds::text[]), 0) = 0 or kind = any(@kinds::text[]))
order by created_at desc, message_id desc
limit @max_rows;

-- name: GetNotificationRecipient :one
-- Where the email about unread messages would go, whether the account wants it, and by which rules it is quiet
-- (internal/quiet). An account that is
-- being deleted gets none any more.
select a.id, a.email, a.locale, a.notify_email, a.quiet, a.time_zone
from memberships m
join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = @member_id
  and m.status = 'active'
  and a.deleted_at is null;

-- name: ClaimNotificationMails :exec
-- Reserves for a job what still has to be told to the member by email: exactly that is what
-- ListNotificationsToMail reads, and exactly that counts as told afterwards (SettleNotificationMails). What only
-- becomes visible later, because its transaction was still running, waits for the next run. What another job
-- has reserved stays that job's: two jobs for the same member thus never write about the same thing. Only
-- when the other job has not touched it for stale_seconds, so it is no longer running, does it pass over.
update notifications d
set mail_claim = @job_id,
    mail_claimed_at = now()
where d.space_id = @space_id
  and d.member_id = @member_id
  and (d.message_id, d.reminder) in (select l.message_id, l.reminder
                                     from notifications l
                                     where l.space_id = @space_id
                                       and l.member_id = @member_id
                                       and l.mail_pending
                                       and (l.mail_claim is null
                                            or l.mail_claim = @job_id
                                            or l.mail_claimed_at < now() - make_interval(secs => @stale_seconds::float8))
                                     order by l.message_id, l.reminder
                                     for no key update);

-- name: ListNotificationsToMail :many
-- What the job has reserved for the email and which of it the member has not read, counted per conversation
-- by reason, the oldest first. A conversation the member has muted in the meantime does not count. A reminder counts
-- also if the member has read the message or muted its conversation; its kind is said as in GetReminderNotification.
-- read_at is the moment of the query by the clock of the database: it measures how old the oldest one is.
select n.conversation_id, c.kind as conversation_kind, coalesce(c.name, '')::text as conversation_name,
       (case when n.reminder then 'reminder' else n.kind end)::text as kind,
       count(*)::bigint as messages, min(n.created_at)::timestamptz as oldest,
       transaction_timestamp()::timestamptz as read_at
from notifications n
join messages msg on msg.space_id = n.space_id and msg.id = n.message_id and msg.deleted_at is null
join conversations c on c.space_id = n.space_id and c.id = n.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = n.space_id and cm.conversation_id = n.conversation_id and cm.member_id = n.member_id
left join thread_subscriptions ts
  on ts.space_id = n.space_id and ts.root_id = n.thread_root_id and ts.member_id = n.member_id
where n.space_id = @space_id
  and n.member_id = @member_id
  and n.mail_pending
  and n.mail_claim = @job_id
  and (n.reminder
       or (cm.notification_level is distinct from 'muted'
           and case when n.thread_root_id is null then n.seq > cm.last_read_seq
                    when ts.root_id is not null then n.seq > ts.last_read_seq
                    else n.not_following end))
group by n.conversation_id, c.kind, c.name, 4
order by min(n.created_at), n.conversation_id, 4
limit @max_rows;

-- name: SettleNotificationMails :exec
-- What the job had reserved no longer belongs in any email: the email has been sent, the member is present
-- or has read it.
update notifications d
set mail_pending = false,
    mail_claim = null,
    mail_claimed_at = null
where d.space_id = @space_id
  and d.member_id = @member_id
  and (d.message_id, d.reminder) in (select l.message_id, l.reminder
                                     from notifications l
                                     where l.space_id = @space_id
                                       and l.member_id = @member_id
                                       and l.mail_pending
                                       and l.mail_claim = @job_id
                                     order by l.message_id, l.reminder
                                     for no key update);

-- name: RemoveOldNotifications :one
-- Across all Spaces; the schema answers this through a function of its own.
select nacho_remove_old_notifications(@created_before, @max_rows)::integer as removed;

-- name: ListVisibleChannelNames :many
-- The names of the channels among ids that the member may see: public ones unless it is a guest
-- (sees_public), and those it belongs to.
select c.id, c.name
from conversations c
where c.space_id = @space_id
  and c.id = any (@ids::uuid[])
  and c.deleted_at is null
  and c.name is not null
  and ((c.kind = 'public' and @sees_public::boolean)
       or exists (select 1 from conversation_members cm
                  where cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id));

-- name: ReleasePushEndpoint :exec
-- The address belongs to the browser: if someone else signs in there, the previous session loses it.
delete from push_subscriptions
where endpoint = @endpoint
  and session_id <> @session_id;

-- name: SetPushSubscription :one
-- One address per session; giving the same one again changes nothing.
insert into push_subscriptions (session_id, account_id, endpoint)
values (@session_id, @account_id, @endpoint)
on conflict (session_id) do update
    set endpoint   = excluded.endpoint,
        created_at = case when push_subscriptions.endpoint = excluded.endpoint
                          then push_subscriptions.created_at else now() end
returning endpoint, created_at;

-- name: TrimPushSubscriptions :exec
-- Leaves an account its newest keep addresses.
delete from push_subscriptions p
where p.account_id = @account_id
  and p.session_id not in (
      select q.session_id from push_subscriptions q
      where q.account_id = @account_id
      order by q.created_at desc, q.session_id desc
      limit @keep);

-- name: DeletePushSubscription :exec
delete from push_subscriptions
where session_id = @session_id;

-- name: DropPushSubscription :exec
-- The push service no longer knows the address. If the browser has reported a new one in the meantime, that
-- one stays.
delete from push_subscriptions
where session_id = @session_id
  and endpoint = @endpoint;

-- name: ListPushSubscriptions :many
-- Where a push for the account goes; nothing if the account has turned this delivery channel off, and nothing
-- to a session that has expired. Each row carries the rules by which the account is quiet (internal/quiet).
select p.session_id, p.endpoint, a.quiet, a.time_zone
from push_subscriptions p
join accounts a on a.id = p.account_id
join sessions s on s.id = p.session_id
where p.account_id = @account_id
  and a.notify_push
  and s.expires_at > now()
order by p.session_id
limit @max_rows;

-- name: DeleteNotificationsOfMember :exec
-- Whoever leaves the Space no longer sees their notifications there; they go with them.
delete from notifications d
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.message_id in (select l.message_id
                       from notifications l
                       where l.space_id = @space_id
                         and l.member_id = @member_id
                       order by l.message_id, l.reminder
                       for update);

-- name: DeleteNotificationsOfMemberIn :exec
-- Whoever leaves a channel no longer sees their notifications from it; they go with them.
delete from notifications d
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.message_id in (select l.message_id
                       from notifications l
                       where l.space_id = @space_id
                         and l.conversation_id = @conversation_id
                         and l.member_id = @member_id
                       order by l.message_id, l.reminder
                       for update);

-- name: DeleteNotificationsLeftIn :exec
-- Like DeleteThreadSubscriptionsLeftIn, for the notifications of members who no longer belong to the
-- conversation.
delete from notifications d
where d.space_id = @space_id
  and (d.member_id, d.message_id) in (select n.member_id, n.message_id
                                      from notifications n
                                      where n.space_id = @space_id
                                        and n.conversation_id = @conversation_id
                                        and not exists (select 1 from conversation_members cm
                                                        where cm.space_id = n.space_id
                                                          and cm.conversation_id = n.conversation_id
                                                          and cm.member_id = n.member_id)
                                      order by n.member_id, n.message_id, n.reminder
                                      for update of n);

-- name: ForgetLeftChannels :one
-- Across all Spaces; the schema answers this through a function of its own.
select nacho_forget_left_channels(@max_rows)::integer as removed;
