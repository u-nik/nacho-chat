-- name: CreateConversation :one
insert into conversations (space_id, id, kind, name, topic, description, is_default, is_main, dm_key, created_by)
values (@space_id, @id, @kind, @name, @topic, @description, @is_default, @is_main, @dm_key, @created_by)
returning *;

-- name: GetConversation :one
select *
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is null;

-- name: GetChannelByName :one
-- Namen von Channels sind je Space eindeutig und klein geschrieben.
select *
from conversations
where space_id = @space_id
  and name = @name::text
  and deleted_at is null;

-- name: LockConversation :one
select *
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is null
for update;

-- name: GetConversationByDMKey :one
select *
from conversations
where space_id = @space_id
  and dm_key = @dm_key;

-- name: GetMainConversation :one
select *
from conversations
where space_id = @space_id
  and is_main
for update;

-- name: LockMainAndChannel :many
-- Der Haupt-Channel und der Channel, der ihn ablöst, in fester Reihenfolge gesperrt: wie überall, wo eine
-- Transaktion mehr als eine Konversation sperrt.
select id
from conversations
where space_id = @space_id
  and (is_main or id = @id)
  and deleted_at is null
order by id
for update;

-- name: ListDefaultConversations :many
-- Die Standard-Channels eines Space; es sind wenige, und wer beitritt, kommt in alle.
select id, last_seq
from conversations
where space_id = @space_id
  and is_default
order by id
for update;

-- name: UpdateConversation :one
update conversations
set name        = @name,
    topic       = @topic,
    description = @description,
    kind        = @kind,
    is_default  = @is_default,
    is_main     = @is_main,
    archived_at = @archived_at,
    version     = version + 1,
    updated_at  = now()
where space_id = @space_id
  and id = @id
returning *;

-- name: MarkConversationDeleted :exec
update conversations
set deleted_at = now(),
    updated_at = now()
where space_id = @space_id
  and id = @id;

-- name: PurgeConversation :execrows
-- Entfernt einen gelöschten Channel endgültig; Mitgliedschaften und Nachrichten gehen mit.
delete from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is not null;

-- name: AdjustConversationMemberCount :exec
update conversations
set member_count = member_count + @delta
where space_id = @space_id
  and id = @id;

-- name: ListConversationsOfMember :many
-- Die Konversationen, denen das Mitglied angehört, mit seinem Lesestand; after_id ist der letzte Eintrag der vorigen Seite.
select sqlc.embed(c), cm.last_read_seq, cm.joined_at, cm.notification_level
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and c.deleted_at is null
  and c.id > @after_id
order by c.id
limit @max_rows;

-- name: ListPublicChannels :many
-- Alle öffentlichen Channels eines Space nach Namen, auch archivierte; mit dem Lesestand, wo das Mitglied dazugehört.
select sqlc.embed(c), cm.last_read_seq, cm.joined_at, cm.notification_level
from conversations c
left join conversation_members cm
       on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id
where c.space_id = @space_id
  and c.kind = 'public'
  and c.deleted_at is null
  and (@search::text = '' or position(@search::text in c.name) > 0)
  and (c.name collate name_order, c.id) > (@after_name::text, @after_id::uuid)
order by c.name collate name_order, c.id
limit @max_rows;

-- name: GetConversationMember :one
select last_read_seq, joined_at, notification_level
from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: AddConversationMember :execrows
insert into conversation_members (space_id, conversation_id, member_id, last_read_seq)
values (@space_id, @conversation_id, @member_id, @last_read_seq)
on conflict do nothing;

-- name: AddActiveMembersToConversation :execrows
-- Alle Mitglieder des Space, die dem Channel noch nicht angehören; sie beginnen mit dem jetzigen Stand als gelesen.
insert into conversation_members (space_id, conversation_id, member_id, last_read_seq)
select m.space_id, @conversation_id, m.id, @last_read_seq
from memberships m
where m.space_id = @space_id
  and m.status in ('active', 'deactivated')
on conflict do nothing;

-- name: RemoveConversationMember :execrows
delete from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: LockChannelsOfMember :many
-- Die Channels eines Mitglieds, in fester Reihenfolge gesperrt, bevor es sie alle verlässt: Wer dort gerade
-- schreibt, ist vorher fertig.
select c.id
from conversations c
join conversation_members cm on cm.space_id = c.space_id and cm.conversation_id = c.id
where c.space_id = @space_id
  and cm.member_id = @member_id
  and c.kind in ('public', 'private')
order by c.id
for update of c;

-- name: RemoveMemberFromChannels :many
-- Wer den Space verlässt, verlässt seine Channels; Direktnachrichten behalten ihre Teilnehmer.
delete from conversation_members cm
using conversations c
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and c.space_id = cm.space_id
  and c.id = cm.conversation_id
  and c.kind in ('public', 'private')
returning cm.conversation_id;

-- name: DecrementConversationMemberCounts :many
update conversations
set member_count = member_count - 1
where space_id = @space_id
  and id = any (@ids::uuid[])
returning id, kind, member_count;

-- name: ListConversationMembers :many
-- Die Mitglieder einer Konversation nach dem Namen, unter dem sie auftreten, mit ihrer Rolle im Space.
select m.id, m.status, m.role, cm.joined_at, a.avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: ListParticipants :many
-- Die Teilnehmer von Direktnachrichten: höchstens acht je Konversation.
select cm.conversation_id, m.id, m.status, a.avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id
where cm.space_id = @space_id
  and cm.conversation_id = any (@conversation_ids::uuid[])
order by cm.conversation_id, m.id;

-- name: GetMemberRef :one
select m.id, m.status, m.role, a.avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = @id;

-- name: CountActiveMembersIn :one
-- Wie viele der genannten Mitglieder im Space aktiv sind.
select count(*)
from memberships
where space_id = @space_id
  and id = any (@ids::uuid[])
  and status = 'active';

-- name: SetLastReadSeq :exec
update conversation_members
set last_read_seq = @last_read_seq
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: ListOwnConversations :many
-- Über alle Spaces des Accounts der Transaktion: Mitgliedschaften und Konversationen (5.5). realtime liest
-- daraus, welche Events eine Verbindung bekommt; max_rows ist die Obergrenze, ab der es warnt.
select space_id, member_id, conversation_id
from own_conversations
order by space_id, conversation_id
limit @max_rows;

-- name: ListUnreadBySpace :many
-- Ungelesenes je Space des Accounts der Transaktion: höchstens so viele Zeilen, wie ein Account Spaces hat.
-- mentions zählt die ungelesenen Nachrichten, die das Mitglied erwähnen, threads die Threads, denen es folgt
-- und in denen es Ungelesenes gibt, muted die Konversationen, die es stumm geschaltet hat: Deren Ungelesenes
-- steckt weder in unread noch in threads.
select o.space_id, sum(o.unread)::bigint as unread, sum(o.mentions)::bigint as mentions,
       coalesce((select t.unread from own_threads t where t.space_id = o.space_id), 0)::bigint as threads,
       (count(*) filter (where o.muted))::bigint as muted
from own_conversations o
group by o.space_id
order by o.space_id;

-- name: CountChannels :one
-- Die Channels des Space, die nicht gelöscht sind, auch archivierte: gegen die Obergrenze je Space.
select count(*)
from conversations
where space_id = @space_id
  and kind in ('public', 'private')
  and deleted_at is null;
