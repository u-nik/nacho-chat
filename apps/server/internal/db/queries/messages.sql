-- name: NextMessageSeq :one
-- Assigns the next sequence number; the row of the conversation is locked meanwhile, no number is left out.
update conversations
set last_seq = last_seq + 1
where space_id = @space_id
  and id = @id
returning last_seq;

-- name: CreateMessage :one
-- Whoever stores a message adds it to the search index in the same transaction (IndexMessages). A message posted
-- through a webhook may carry a label (label_name, label_emoji), one sent through a connected application its name (via).
-- A reply that also goes to the conversation has its place there in conversation_seq. Only a message that is no reply has
-- a priority or asks to be acknowledged.
insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, kind, thread_root_id, search_indexed,
                      label_name, label_emoji, via, conversation_seq, priority, acknowledgement_requested)
values (@space_id, @id, @conversation_id, @seq, @author_id, @client_id, @body, @kind, @thread_root_id, true,
        sqlc.narg('label_name'), sqlc.narg('label_emoji'), sqlc.narg('via'), sqlc.narg('conversation_seq'),
        sqlc.narg('priority'), @acknowledgement_requested)
returning *;

-- name: NoteReply :one
-- The root message assigns the next sequence number of its thread and remembers who replied last: the newest
-- five, each person once. Its row is locked meanwhile.
update messages
set reply_count    = reply_count + 1,
    last_reply_seq = last_reply_seq + 1,
    last_reply_at  = now(),
    reply_authors  = (array [@author_id::uuid] || array_remove(reply_authors, @author_id::uuid))[1:5],
    revision       = revision + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: TouchMessage :one
-- Something about the message has changed that is not in its row (a reaction, one of its files).
update messages
set revision = revision + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: GetMessageByClientID :one
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and author_id = @author_id
  and client_id = @client_id;

-- name: GetMessage :one
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id;

-- name: LockMessage :one
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id
for update;

-- name: UpdateMessageBody :one
-- An edit through a connected application gives the message its name (via); any other keeps the one it has.
update messages
set body      = @body,
    via       = coalesce(sqlc.narg('via'), via),
    edited_at = now(),
    revision  = revision + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: MarkMessageDeleted :one
-- The text disappears immediately, with the application it came through and what marked the message; the row stays as a
-- placeholder in the sequence.
update messages
set body                      = '',
    via                       = null,
    priority                  = null,
    acknowledgement_requested = false,
    deleted_at                = now(),
    revision                  = revision + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: ListMessagesBefore :many
-- Backward from before; the application turns the page around again. Of the replies in threads, the message history
-- holds those that were also sent to the conversation, at their place in it (conversation_seq). Each half reads its own
-- index and at most a page of it.
select sqlc.embed(m)
from (
    (select h.id, h.seq as place
     from messages h
     where h.space_id = @space_id
       and h.conversation_id = @conversation_id
       and h.thread_root_id is null
       and h.seq < @before
     order by h.seq desc
     limit @max_rows)
    union all
    (select r.id, r.conversation_seq as place
     from messages r
     where r.space_id = @space_id
       and r.conversation_id = @conversation_id
       and r.conversation_seq is not null
       and r.conversation_seq < @before
     order by r.conversation_seq desc
     limit @max_rows)
) p
join messages m on m.space_id = @space_id and m.id = p.id
order by p.place desc
limit @max_rows;

-- name: ListMessagesAfter :many
select sqlc.embed(m)
from (
    (select h.id, h.seq as place
     from messages h
     where h.space_id = @space_id
       and h.conversation_id = @conversation_id
       and h.thread_root_id is null
       and h.seq > @after
     order by h.seq
     limit @max_rows)
    union all
    (select r.id, r.conversation_seq as place
     from messages r
     where r.space_id = @space_id
       and r.conversation_id = @conversation_id
       and r.conversation_seq is not null
       and r.conversation_seq > @after
     order by r.conversation_seq
     limit @max_rows)
) p
join messages m on m.space_id = @space_id and m.id = p.id
order by p.place
limit @max_rows;

-- name: ListMessagesByIDs :many
select *
from messages
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListRepliesBefore :many
-- The replies of a thread, backward from before.
select *
from messages
where space_id = @space_id
  and thread_root_id = @thread_root_id::uuid
  and seq < @before
order by seq desc
limit @max_rows;

-- name: ListRepliesAfter :many
select *
from messages
where space_id = @space_id
  and thread_root_id = @thread_root_id::uuid
  and seq > @after
order by seq
limit @max_rows;

-- name: ListMemberRefs :many
-- Names for member IDs, for example for the authors of a page of the message history.
select m.id, m.status, m.kind, m.role, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated
from memberships m
left join accounts a on a.id = m.account_id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
where m.space_id = @space_id
  and m.id = any (@ids::uuid[]);

-- name: GetReactionSpelling :one
-- The spelling under which the message carries the emoji with this key: that of whoever reacted first. Every
-- other reaction with the key takes it over. Rows without a key are from before the key existed or from a pod
-- of the previous release; nacho_emoji_key reads theirs.
select emoji
from reactions
where space_id = @space_id
  and message_id = @message_id
  and coalesce(emoji_key, nacho_emoji_key(emoji)) = @emoji_key::text
order by created_at, emoji
limit 1;

-- name: AddReaction :execrows
-- No row if the member already reacts with this key, under whichever spelling. The row repeats the author of the message:
-- ListActivity finds the reactions to somebody's messages by it.
insert into reactions (space_id, message_id, emoji, emoji_key, member_id, message_author_id)
select @space_id, @message_id, @emoji, @emoji_key::text, @member_id,
       (select m.author_id from messages m where m.space_id = @space_id and m.id = @message_id)
where not exists (
    select 1 from reactions
    where space_id = @space_id
      and message_id = @message_id
      and member_id = @member_id
      and coalesce(emoji_key, nacho_emoji_key(emoji)) = @emoji_key::text
);

-- name: RemoveReaction :execrows
-- Takes back the reaction of the member with this key, under whichever spelling it is stored.
delete from reactions
where space_id = @space_id
  and message_id = @message_id
  and member_id = @member_id
  and coalesce(emoji_key, nacho_emoji_key(emoji)) = @emoji_key::text;

-- name: CountReactionEmoji :one
-- How many different emoji the message carries; two spellings of one count once.
select count(distinct coalesce(emoji_key, nacho_emoji_key(emoji)))
from reactions
where space_id = @space_id
  and message_id = @message_id;

-- name: DeleteReactionsOfMessage :exec
delete from reactions
where space_id = @space_id
  and message_id = @message_id;

-- name: SummarizeReactions :many
-- Per message and emoji: how many reacted and whether the member is among them; in the order in which the
-- emoji first appeared on the message. Two spellings of an emoji are one entry, under the spelling that
-- arrived first, and a member who gave both counts once: until the job reaction_keys has merged them, rows
-- from before the key existed can still carry either.
select message_id,
       (array_agg(emoji order by created_at, emoji))[1]::text as emoji,
       count(distinct member_id)::bigint as count,
       bool_or(member_id = @member_id)::boolean as reacted,
       min(created_at)::timestamptz as first_at
from reactions
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
group by message_id, coalesce(emoji_key, nacho_emoji_key(emoji))
order by message_id, min(created_at), coalesce(emoji_key, nacho_emoji_key(emoji));

-- name: ListReactions :many
-- Who reacted how, in the order of the reactions. Like SummarizeReactions, it shows two spellings of an emoji
-- as the one that arrived first and a member who gave both once, with the earlier of the two. The page goes
-- by the key of the emoji: the spelling shown can change between two pages.
with shown as (
    select x.member_id, x.created_at, x.emoji_key,
           first_value(x.emoji) over (partition by x.emoji_key order by x.created_at, x.emoji) as emoji,
           row_number() over (partition by x.emoji_key, x.member_id order by x.created_at, x.emoji) as nth
    from (
        select member_id, created_at, emoji, coalesce(emoji_key, nacho_emoji_key(emoji))::text as emoji_key
        from reactions
        where space_id = @space_id
          and message_id = @message_id
    ) x
)
select s.emoji::text as emoji, s.emoji_key, s.created_at, m.id, m.status, m.kind, m.role, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space
from shown s
join memberships m on m.space_id = @space_id and m.id = s.member_id
left join accounts a on a.id = m.account_id
where s.nth = 1
  and (s.created_at, s.member_id, s.emoji_key) > (@after_at::timestamptz, @after_member::uuid, @after_key::text)
order by s.created_at, s.member_id, s.emoji_key
limit @max_rows;

-- name: GetAcknowledgement :one
-- When the member acknowledged the message. The caller holds the message, as whoever writes these rows does.
select acknowledged_at
from message_acknowledgements
where space_id = @space_id
  and message_id = @message_id
  and member_id = @member_id;

-- name: AddAcknowledgement :one
insert into message_acknowledgements (space_id, message_id, member_id)
values (@space_id, @message_id, @member_id)
returning acknowledged_at;

-- name: RemoveAcknowledgement :exec
delete from message_acknowledgements
where space_id = @space_id
  and message_id = @message_id
  and member_id = @member_id;

-- name: DeleteAcknowledgementsOfMessage :exec
delete from message_acknowledgements
where space_id = @space_id
  and message_id = @message_id;

-- name: SummarizeAcknowledgements :many
-- Per message: how many members have acknowledged it, and when @member_id did. A message nobody has acknowledged is not in
-- the result.
select given.message_id, given.count, own.acknowledged_at as own_at
from (select k.message_id, count(*)::bigint as count
      from message_acknowledgements k
      where k.space_id = @space_id
        and k.message_id = any (@message_ids::uuid[])
      group by k.message_id) given
left join message_acknowledgements own
    on own.space_id = @space_id and own.message_id = given.message_id and own.member_id = @member_id;

-- name: ListAcknowledgements :many
-- Who has acknowledged a message, in the order they did, whether or not they still belong to the conversation.
select k.acknowledged_at, m.id, m.status, m.kind, m.role, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space
from message_acknowledgements k
join memberships m on m.space_id = k.space_id and m.id = k.member_id
left join accounts a on a.id = m.account_id
where k.space_id = @space_id
  and k.message_id = @message_id
  and (k.acknowledged_at, k.member_id) > (@after_at::timestamptz, @after_member::uuid)
order by k.acknowledged_at, k.member_id
limit @max_rows;

-- name: ListMissingAcknowledgements :many
-- Who could acknowledge a message and has not, by the name they appear under: the active people who belong to its
-- conversation now, without its author. Bots do not, nor do external members, who are not here.
select m.id, m.status, m.kind, m.role, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id <> @author_id
  and m.kind = 'person'
  and m.status = 'active'
  and not exists (select 1
                  from message_acknowledgements k
                  where k.space_id = cm.space_id
                    and k.message_id = @message_id
                    and k.member_id = cm.member_id)
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: SpacesWithUnkeyedReactions :many
select nacho_spaces_with_unkeyed_reactions(@max_rows);

-- name: ListMessagesWithUnkeyedReactions :many
-- The next messages of a Space after @after that carry a reaction without a key, or one since @since without the author
-- of its message, in the order of their ID. No index holds them (migration 00018): the query walks the reactions of the
-- Space, and @after keeps a run from walking the same ones again.
select distinct message_id
from reactions
where space_id = @space_id
  and message_id > @after
  and (emoji_key is null or (message_author_id is null and created_at > @since::timestamptz))
order by message_id
limit @max_rows;

-- name: HasUnkeyedReactions :one
-- Whether the message still carries a reaction without a key.
select exists (
    select 1 from reactions
    where space_id = @space_id
      and message_id = @message_id
      and emoji_key is null
);

-- name: LockMessagesForReactionKeys :many
-- Locks the messages whose reactions the job reaction_keys rewrites, in the order of their ID: whoever reacts
-- to one of them right now is waited for, and waits in turn. A message removed in the meantime drops out; its
-- reactions went with it.
select id
from messages
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for no key update;

-- name: DropRepeatedReactions :execrows
-- Of the reactions a member gave to a message under two spellings of one emoji, the earlier stays.
delete from reactions r
using reactions earlier
where r.space_id = @space_id
  and r.message_id = any (@message_ids::uuid[])
  and earlier.space_id = r.space_id
  and earlier.message_id = r.message_id
  and earlier.member_id = r.member_id
  and coalesce(earlier.emoji_key, nacho_emoji_key(earlier.emoji)) = coalesce(r.emoji_key, nacho_emoji_key(r.emoji))
  and (earlier.created_at, earlier.emoji) < (r.created_at, r.emoji);

-- name: KeyReactions :execrows
-- Gives every reaction of the messages its key and the spelling that arrived first for it on its message.
-- DropRepeatedReactions runs before: afterwards no member has two rows that would become the same.
update reactions r
set emoji     = first.emoji,
    emoji_key = first.emoji_key
from (
    select distinct on (x.message_id, x.emoji_key) x.message_id, x.emoji_key, x.emoji
    from (
        select message_id, emoji, created_at, coalesce(emoji_key, nacho_emoji_key(emoji)) as emoji_key
        from reactions
        where space_id = @space_id
          and message_id = any (@message_ids::uuid[])
    ) x
    order by x.message_id, x.emoji_key, x.created_at, x.emoji
) first
where r.space_id = @space_id
  and r.message_id = first.message_id
  and coalesce(r.emoji_key, nacho_emoji_key(r.emoji)) = first.emoji_key
  and (r.emoji_key is null or r.emoji <> first.emoji);

-- name: AttributeReactions :execrows
-- Gives every reaction of the messages the author of its message, where it does not name one yet.
update reactions r
set message_author_id = m.author_id
from messages m
where r.space_id = @space_id
  and r.message_id = any (@message_ids::uuid[])
  and r.message_author_id is null
  and m.space_id = r.space_id
  and m.id = r.message_id;

-- name: DeleteMentionsOfMessage :exec
delete from mentions
where space_id = @space_id
  and message_id = @message_id;

-- name: AddMentions :exec
-- One row per mentioned member of the Space.
insert into mentions (space_id, message_id, conversation_id, thread_root_id, seq, author_id, member_id)
select @space_id, @message_id, @conversation_id, @thread_root_id, @seq, @author_id, m.id
from memberships m
where m.space_id = @space_id
  and m.id = any (@member_ids::uuid[]);

-- name: AddMentionOfEveryone :exec
insert into mentions (space_id, message_id, conversation_id, thread_root_id, seq, author_id, member_id)
values (@space_id, @message_id, @conversation_id, @thread_root_id, @seq, @author_id, null);

-- name: CountUnreadMentions :many
-- In how many unread messages the member is mentioned, per conversation: personally or together with
-- everyone, never in own messages and not in threads. A mention in a reply that also went to the conversation counts:
-- its row has no thread (chat.recordMentions).
select cm.conversation_id, count(distinct x.message_id)::bigint as mentions
from conversation_members cm
join mentions x
  on x.space_id = cm.space_id
 and x.conversation_id = cm.conversation_id
 and x.thread_root_id is null
 and x.seq > cm.last_read_seq
 and x.author_id <> cm.member_id
 and (x.member_id = cm.member_id or x.member_id is null)
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and cm.conversation_id = any (@conversation_ids::uuid[])
group by cm.conversation_id;

-- name: ListMentionCountChanges :many
-- Whose number of unread mentions in the conversation an edit of a message of the history changes: members of the
-- conversation for whom it is unread and who did not write it, among member_ids or, with everyone, all of them;
-- except_ids counted it before the edit as well as after. max_rows is one more than the caller tells one by one.
select cm.member_id
from conversation_members cm
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id <> @author_id
  and cm.last_read_seq < @seq
  and (@everyone::boolean or cm.member_id = any (@member_ids::uuid[]))
  and not (cm.member_id = any (@except_ids::uuid[]))
order by cm.member_id
limit @max_rows;

-- name: FollowThread :execrows
-- The member follows the thread from last_read_seq on; whoever already follows it keeps their read state.
insert into thread_subscriptions (space_id, root_id, member_id, conversation_id, last_read_seq)
values (@space_id, @root_id, @member_id, @conversation_id, @last_read_seq)
on conflict do nothing;

-- name: FollowThreadAsMembers :many
-- Of the given members, those who belong to the conversation and do not follow the thread yet start following
-- it.
insert into thread_subscriptions (space_id, root_id, member_id, conversation_id, last_read_seq)
select cm.space_id, @root_id, cm.member_id, cm.conversation_id, @last_read_seq
from conversation_members cm
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id = any (@member_ids::uuid[])
on conflict do nothing
returning member_id;

-- name: PassOwnReply :exec
-- What an application sends for a member does not say that the member has read what came before (specification 3.30):
-- their read state in the thread moves past the reply only where nothing before it was unread. The replies up to
-- expired_reply_seq are gone (3.35).
update thread_subscriptions
set last_read_seq = @seq
where space_id = @space_id
  and root_id = @root_id
  and member_id = @member_id
  and greatest(last_read_seq, @expired_reply_seq::bigint) + 1 = @seq;

-- name: UnfollowThread :execrows
delete from thread_subscriptions
where space_id = @space_id
  and root_id = @root_id
  and member_id = @member_id;

-- name: GetThreadSubscription :one
select last_read_seq
from thread_subscriptions
where space_id = @space_id
  and root_id = @root_id
  and member_id = @member_id;

-- name: SetThreadReadSeq :execrows
update thread_subscriptions
set last_read_seq = @last_read_seq
where space_id = @space_id
  and root_id = @root_id
  and member_id = @member_id;

-- name: ListUnreadThreadPositions :many
-- The threads the member follows and has not read to the end, and how far they reach: those of the Space, or with
-- conversation_ids those in these conversations. Only from conversations they still belong to. Everybody is past the
-- replies up to expired_reply_seq.
select ts.root_id, r.last_reply_seq
from thread_subscriptions ts
join messages r on r.space_id = ts.space_id and r.id = ts.root_id
join conversation_members cm
  on cm.space_id = ts.space_id and cm.conversation_id = ts.conversation_id and cm.member_id = ts.member_id
join conversations c on c.space_id = ts.space_id and c.id = ts.conversation_id and c.deleted_at is null
where ts.space_id = @space_id
  and ts.member_id = @member_id
  and r.last_reply_seq > greatest(ts.last_read_seq, r.expired_reply_seq)
  and (@everything::boolean or ts.conversation_id = any (@conversation_ids::uuid[]))
order by ts.root_id;

-- name: ReadThreads :exec
-- As ReadConversations, for threads the member follows.
update thread_subscriptions d
set last_read_seq = target.last_reply_seq
from (select l.root_id, t.last_reply_seq
      from thread_subscriptions l
      join (select unnest(@root_ids::uuid[]) as id, unnest(@last_reply_seqs::bigint[]) as last_reply_seq) t
           on t.id = l.root_id
      where l.space_id = @space_id
        and l.member_id = @member_id
        and l.last_read_seq < t.last_reply_seq
      order by l.root_id
      for no key update of l) target
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.root_id = target.root_id;

-- name: ListThreadFollowers :many
-- Who follows the thread and still belongs to its conversation. Whoever leaves a channel loses the row
-- (DeleteThreadSubscriptionsOfMemberIn); the join covers the rows from before that was so, until
-- left_channel_cleanup has removed them.
select ts.member_id
from thread_subscriptions ts
join conversation_members cm
  on cm.space_id = ts.space_id and cm.conversation_id = ts.conversation_id and cm.member_id = ts.member_id
where ts.space_id = @space_id
  and ts.root_id = @root_id
order by ts.member_id;

-- name: ListThreadsOfMember :many
-- The threads the member follows, the newest reply first; only from conversations it still belongs to, and
-- with conversation_id only those of that conversation. before_at and before_id are the last entry of the
-- previous page.
select sqlc.embed(r), ts.last_read_seq,
       coalesce(r.last_reply_at, r.created_at)::timestamptz as moved_at
from thread_subscriptions ts
join messages r on r.space_id = ts.space_id and r.id = ts.root_id
join conversations c on c.space_id = r.space_id and c.id = r.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = ts.member_id
where ts.space_id = @space_id
  and ts.member_id = @member_id
  and (sqlc.narg('conversation_id')::uuid is null or ts.conversation_id = sqlc.narg('conversation_id'))
  and (coalesce(r.last_reply_at, r.created_at), r.id) < (@before_at::timestamptz, @before_id::uuid)
order by coalesce(r.last_reply_at, r.created_at) desc, r.id desc
limit @max_rows;

-- name: DeleteThreadSubscriptionsOfMember :exec
-- Whoever leaves the Space no longer follows any thread in it.
delete from thread_subscriptions d
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.root_id in (select l.root_id
                    from thread_subscriptions l
                    where l.space_id = @space_id
                      and l.member_id = @member_id
                    order by l.root_id
                    for update);

-- name: DeleteThreadSubscriptionsOfMemberIn :exec
-- Whoever leaves a channel no longer follows any thread in it; back in the channel, they follow nothing.
delete from thread_subscriptions d
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.root_id in (select l.root_id
                    from thread_subscriptions l
                    where l.space_id = @space_id
                      and l.conversation_id = @conversation_id
                      and l.member_id = @member_id
                    order by l.root_id
                    for update);

-- name: DeleteThreadSubscriptionsLeftIn :exec
-- What members who no longer belong to the conversation still follow there: rows from before leaving a
-- channel removed them. Before everyone is added to the channel at once. No index leads to the
-- subscriptions of a conversation: the statement reads those of the Space, once per such change.
delete from thread_subscriptions d
where d.space_id = @space_id
  and (d.root_id, d.member_id) in (select ts.root_id, ts.member_id
                                   from thread_subscriptions ts
                                   where ts.space_id = @space_id
                                     and ts.conversation_id = @conversation_id
                                     and not exists (select 1 from conversation_members cm
                                                     where cm.space_id = ts.space_id
                                                       and cm.conversation_id = ts.conversation_id
                                                       and cm.member_id = ts.member_id)
                                   order by ts.root_id, ts.member_id
                                   for update of ts);

-- name: ListMessagesToPurge :many
-- The next messages outside threads of the conversations up to last_conversation, for the job that removes a channel or a
-- Space for good. It starts behind the message the job removed last: what is gone stays in the index for a while, and
-- each batch would otherwise pass over all of it again.
select id, conversation_id, seq
from messages
where space_id = @space_id
  and thread_root_id is null
  and (conversation_id, seq) > (@after_conversation::uuid, @after_seq::bigint)
  and conversation_id <= @last_conversation::uuid
order by conversation_id, seq
limit @max_rows;

-- name: ListRepliesToPurge :many
-- The replies to these messages, which go before them: a message takes all of its replies along, however many.
select id
from messages
where space_id = @space_id
  and thread_root_id = any (@root_ids::uuid[])
limit @max_rows;

-- name: LockMessagesToPurge :exec
-- Before messages go for good: whoever notes the picture of a preview on one of them right now is waited for, as their
-- removal would wait for them. In the order of their ID, as the search index jobs lock several messages.
select 1
from messages
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for update;

-- name: PurgeMessages :execrows
-- With each message goes what hangs on it. The policy allows it only in a deleted channel, in a Space whose removal has
-- begun, and for what retention removes (3.35).
delete from messages
where space_id = @space_id
  and id = any (@ids::uuid[]);
