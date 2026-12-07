-- name: NextMessageSeq :one
-- Vergibt die nächste Sequenznummer; die Zeile der Konversation ist dabei gesperrt, die Folge bleibt lückenlos.
update conversations
set last_seq = last_seq + 1
where space_id = @space_id
  and id = @id
returning last_seq;

-- name: CreateMessage :one
-- Wer eine Nachricht speichert, trägt sie in derselben Transaktion in den Suchindex ein (IndexMessages).
insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, kind, thread_root_id, search_indexed)
values (@space_id, @id, @conversation_id, @seq, @author_id, @client_id, @body, @kind, @thread_root_id, true)
returning *;

-- name: NoteReply :one
-- Die Ausgangsnachricht vergibt die nächste Sequenznummer ihres Threads und merkt sich, wer zuletzt
-- geantwortet hat: die jüngsten fünf, jede Person einmal. Ihre Zeile ist dabei gesperrt.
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
-- Etwas an der Nachricht hat sich geändert, das nicht in ihrer Zeile steht (eine Reaction).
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
update messages
set body      = @body,
    edited_at = now(),
    revision  = revision + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: MarkMessageDeleted :one
-- Der Text verschwindet sofort; die Zeile bleibt als Platzhalter in der Sequenz.
update messages
set body       = '',
    deleted_at = now(),
    revision   = revision + 1
where space_id = @space_id
  and id = @id
returning *;

-- name: ListMessagesBefore :many
-- Rückwärts von before; die Anwendung dreht die Seite wieder um. Antworten in Threads stehen nicht im Verlauf.
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and thread_root_id is null
  and seq < @before
order by seq desc
limit @max_rows;

-- name: ListMessagesAfter :many
select *
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and thread_root_id is null
  and seq > @after
order by seq
limit @max_rows;

-- name: ListRepliesBefore :many
-- Die Antworten eines Threads, rückwärts von before.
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
-- Namen zu Mitglieds-IDs, etwa für die Verfasser einer Seite des Verlaufs.
select m.id, m.status, a.avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = any (@ids::uuid[]);

-- name: AddReaction :execrows
insert into reactions (space_id, message_id, emoji, member_id)
values (@space_id, @message_id, @emoji, @member_id)
on conflict do nothing;

-- name: RemoveReaction :execrows
delete from reactions
where space_id = @space_id
  and message_id = @message_id
  and emoji = @emoji
  and member_id = @member_id;

-- name: HasReactionEmoji :one
-- Ob die Nachricht dieses Emoji schon trägt, von wem auch immer.
select exists (
    select 1 from reactions
    where space_id = @space_id
      and message_id = @message_id
      and emoji = @emoji
);

-- name: CountReactionEmoji :one
-- Wie viele verschiedene Emoji die Nachricht trägt.
select count(distinct emoji)
from reactions
where space_id = @space_id
  and message_id = @message_id;

-- name: DeleteReactionsOfMessage :exec
delete from reactions
where space_id = @space_id
  and message_id = @message_id;

-- name: SummarizeReactions :many
-- Je Nachricht und Emoji: wie viele reagiert haben und ob das Mitglied darunter ist; in der Reihenfolge, in
-- der die Emoji an der Nachricht zum ersten Mal erschienen.
select message_id, emoji, count(*)::bigint as count,
       bool_or(member_id = @member_id)::boolean as reacted,
       min(created_at)::timestamptz as first_at
from reactions
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
group by message_id, emoji
order by message_id, min(created_at), emoji;

-- name: ListReactions :many
-- Wer wie reagiert hat, in der Reihenfolge der Reactions.
select r.emoji, r.created_at, m.id, m.status, a.avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from reactions r
join memberships m on m.space_id = r.space_id and m.id = r.member_id
left join accounts a on a.id = m.account_id
where r.space_id = @space_id
  and r.message_id = @message_id
  and (r.created_at, r.member_id, r.emoji) > (@after_at::timestamptz, @after_member::uuid, @after_emoji::text)
order by r.created_at, r.member_id, r.emoji
limit @max_rows;

-- name: DeleteMentionsOfMessage :exec
delete from mentions
where space_id = @space_id
  and message_id = @message_id;

-- name: AddMentions :exec
-- Eine Zeile je erwähntem Mitglied des Space.
insert into mentions (space_id, message_id, conversation_id, thread_root_id, seq, author_id, member_id)
select @space_id, @message_id, @conversation_id, @thread_root_id, @seq, @author_id, m.id
from memberships m
where m.space_id = @space_id
  and m.id = any (@member_ids::uuid[]);

-- name: AddMentionOfEveryone :exec
insert into mentions (space_id, message_id, conversation_id, thread_root_id, seq, author_id, member_id)
values (@space_id, @message_id, @conversation_id, @thread_root_id, @seq, @author_id, null);

-- name: CountUnreadMentions :many
-- In wie vielen ungelesenen Nachrichten das Mitglied erwähnt ist, je Konversation: selbst oder mit allen,
-- nie in eigenen Nachrichten und nicht in Threads.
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

-- name: FollowThread :execrows
-- Das Mitglied folgt dem Thread ab last_read_seq; wer ihm schon folgt, behält seinen Lesestand.
insert into thread_subscriptions (space_id, root_id, member_id, conversation_id, last_read_seq)
values (@space_id, @root_id, @member_id, @conversation_id, @last_read_seq)
on conflict do nothing;

-- name: FollowThreadAsMembers :many
-- Von den genannten folgen dem Thread neu, wer der Konversation angehört und ihm noch nicht folgt.
insert into thread_subscriptions (space_id, root_id, member_id, conversation_id, last_read_seq)
select cm.space_id, @root_id, cm.member_id, cm.conversation_id, @last_read_seq
from conversation_members cm
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id = any (@member_ids::uuid[])
on conflict do nothing
returning member_id;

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

-- name: ListThreadFollowers :many
-- Wer dem Thread folgt und seiner Konversation noch angehört: Wer sie verlassen hat, behält die Zeile,
-- hört aber nichts mehr von dem, was dort geschieht.
select ts.member_id
from thread_subscriptions ts
join conversation_members cm
  on cm.space_id = ts.space_id and cm.conversation_id = ts.conversation_id and cm.member_id = ts.member_id
where ts.space_id = @space_id
  and ts.root_id = @root_id
order by ts.member_id;

-- name: ListThreadsOfMember :many
-- Die Threads, denen das Mitglied folgt, die jüngste Antwort zuerst; nur aus Konversationen, denen es
-- noch angehört. before_at und before_id sind der letzte Eintrag der vorigen Seite.
select sqlc.embed(r), ts.last_read_seq,
       coalesce(r.last_reply_at, r.created_at)::timestamptz as moved_at
from thread_subscriptions ts
join messages r on r.space_id = ts.space_id and r.id = ts.root_id
join conversations c on c.space_id = r.space_id and c.id = r.conversation_id and c.deleted_at is null
join conversation_members cm
  on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = ts.member_id
where ts.space_id = @space_id
  and ts.member_id = @member_id
  and (coalesce(r.last_reply_at, r.created_at), r.id) < (@before_at::timestamptz, @before_id::uuid)
order by coalesce(r.last_reply_at, r.created_at) desc, r.id desc
limit @max_rows;

-- name: DeleteThreadSubscriptionsOfMember :exec
-- Wer den Space verlässt, folgt keinem Thread mehr darin.
delete from thread_subscriptions
where space_id = @space_id
  and member_id = @member_id;
