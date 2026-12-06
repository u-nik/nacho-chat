-- name: SetNotificationLevel :execrows
-- Wie laut die Konversation für das Mitglied ist; leer heißt Voreinstellung ihrer Art.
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
-- Wen eine Nachricht des Verlaufs etwas angeht, außer wer sie schrieb: wer in der Konversation alles hören
-- will, wen sie beim Namen nennt und, wenn sie alle anspricht (everyone), jeden, für den sie nicht stumm
-- ist. level ist die Stufe des Mitglieds, named, ob die Nachricht es nennt. Seitenweise nach Mitglied;
-- after_id ist das letzte der vorigen Seite. named_only lässt nur, wen die Nachricht nennt: Die kommen
-- zuerst an die Reihe, damit die Grenze des Jobs keinen von ihnen trifft.
select cm.member_id, a.id as account_id, a.notify_push, a.notify_email,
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
-- Wen eine Antwort etwas angeht, außer wer sie schrieb: wer dem Thread folgt, seiner Konversation noch
-- angehört und sie nicht stumm gestellt hat. Wen eine Antwort nennt, der folgt dem Thread schon (3.8);
-- named_only lässt nur diese.
select ts.member_id, a.id as account_id, a.notify_push, a.notify_email,
       exists (select 1 from mentions x
               where x.space_id = ts.space_id and x.message_id = @message_id and x.member_id = ts.member_id) as named,
       exists (select 1 from push_subscriptions p where p.account_id = a.id) as has_push
from thread_subscriptions ts
join conversation_members cm
  on cm.space_id = ts.space_id and cm.conversation_id = ts.conversation_id and cm.member_id = ts.member_id
join memberships ms on ms.space_id = ts.space_id and ms.id = ts.member_id and ms.status = 'active'
join accounts a on a.id = ms.account_id
where ts.space_id = @space_id
  and ts.root_id = @root_id
  and ts.member_id <> @author_id
  and ts.member_id > @after_id
  and cm.notification_level is distinct from 'muted'
  and (not @named_only::boolean
       or ts.member_id in (select x.member_id from mentions x
                           where x.space_id = @space_id and x.message_id = @message_id))
order by ts.member_id
limit @max_rows;

-- name: HoldConversation :one
-- Hält die Konversation fest und zeigt, ob es sie noch gibt. Wer in ihr liest oder auf sie verweist, kommt
-- daran vorbei; wer sie mit for update sperrt, wie das Senden, wartet, bis diese kurze Transaktion endet, und
-- sie umgekehrt auf ihn. Zeilen, die auf sie verweisen, kommen so in der Reihenfolge an ihre Sperren, in der
-- jede Transaktion sperrt.
select id
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is null
for key share;

-- name: HoldMessage :one
-- Wie HoldConversation, für die Nachricht; nichts, wenn sie inzwischen gelöscht ist.
select id
from messages
where space_id = @space_id
  and conversation_id = @conversation_id
  and id = @id
  and deleted_at is null
for key share;

-- name: AddNotifications :many
-- Je Mitglied eine Zeile zur Nachricht, alle aus demselben Grund; wen es schon gibt, den übergeht die
-- Abfrage und nennt ihn nicht: So löst ein wiederholter Job nichts doppelt aus. Wer die Konversation
-- inzwischen verlassen oder stumm gestellt hat, bekommt keine. In fester Reihenfolge, damit zwei Läufe zur
-- selben Nachricht nicht aufeinander warten.
-- Wer den Space verlässt, bleibt Teilnehmer seiner Direktnachrichten; dass er geht, zeigt nur die
-- Mitgliedschaft. Die Abfrage hält sie mit for share fest: Wer das Mitglied gerade entfernt, sperrt sie mit
-- for no key update und löscht seine Benachrichtigungen (ForgetMember). Kommt er zuerst, wartet die Abfrage
-- und sieht danach, dass das Mitglied nicht mehr aktiv ist; kommt sie zuerst, wartet er und löscht auch,
-- was sie angelegt hat.
insert into notifications (space_id, member_id, message_id, conversation_id, kind, thread_root_id, seq, mail_pending)
select @space_id, cm.member_id, @message_id, @conversation_id, @kind, sqlc.narg('thread_root_id'), @seq, @mail_pending
from conversation_members cm
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and cm.member_id = any (@member_ids::uuid[])
  and cm.notification_level is distinct from 'muted'
  and exists (select 1
              from memberships m
              where m.space_id = @space_id
                and m.id = cm.member_id
                and m.status = 'active'
              for share)
order by cm.member_id
on conflict do nothing
returning member_id;

-- name: DeleteNotificationsOfMessage :exec
delete from notifications
where space_id = @space_id
  and message_id = @message_id;

-- name: GetNotification :one
select kind, conversation_id, thread_root_id, created_at
from notifications
where space_id = @space_id
  and member_id = @member_id
  and message_id = @message_id;

-- name: ListOwnNotifications :many
-- Worüber der Account der Transaktion benachrichtigt wurde und was er davon nicht gelesen hat, über alle
-- seine Spaces, die jüngste Benachrichtigung zuerst: geordnet danach, wann sie entstand, nicht nach der
-- Nachricht. Eine ältere Nachricht kann ihre Benachrichtigung später bekommen als eine jüngere.
-- before_at und before_id sind der letzte Eintrag der vorigen Seite.
select space_id, conversation_id, message_id, kind, created_at
from own_notifications
where (created_at, message_id) < (@before_at::timestamptz, @before_id::uuid)
order by created_at desc, message_id desc
limit @max_rows;

-- name: GetNotificationRecipient :one
-- An wen die E-Mail über Ungelesenes ginge, und ob der Account sie will. Ein Account, der gelöscht wird,
-- bekommt keine mehr.
select a.id, a.email, a.locale, a.notify_email, a.keycloak_id
from memberships m
join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = @member_id
  and m.status = 'active'
  and a.deleted_at is null;

-- name: ClaimNotificationMails :exec
-- Merkt für einen Job vor, was dem Mitglied noch per E-Mail zu sagen ist: Genau das liest
-- ListNotificationsToMail, und genau das gilt danach als gesagt (SettleNotificationMails). Was erst später
-- sichtbar wird, weil seine Transaktion noch lief, wartet auf den nächsten Lauf. Was ein anderer Job
-- vorgemerkt hat, bleibt seins: Zwei Jobs desselben Mitglieds schreiben so nie über dasselbe. Erst wenn
-- der andere es stale_seconds lang nicht mehr angefasst hat, also nicht mehr läuft, geht es über.
update notifications
set mail_claim = @job_id,
    mail_claimed_at = now()
where space_id = @space_id
  and member_id = @member_id
  and mail_pending
  and (mail_claim is null
       or mail_claim = @job_id
       or mail_claimed_at < now() - make_interval(secs => @stale_seconds::float8));

-- name: ListNotificationsToMail :many
-- Was der Job für die E-Mail vorgemerkt hat und was das Mitglied davon nicht gelesen hat, je Konversation
-- gezählt nach Grund, das Älteste zuerst. Eine Konversation, die es inzwischen stumm gestellt hat, zählt nicht.
-- read_at ist der Augenblick der Abfrage nach der Uhr der Datenbank: Daran misst sich, wie alt das Älteste ist.
select n.conversation_id, c.kind as conversation_kind, coalesce(c.name, '')::text as conversation_name, n.kind,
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
  and cm.notification_level is distinct from 'muted'
  and case when n.thread_root_id is null then n.seq > cm.last_read_seq
           else ts.root_id is not null and n.seq > ts.last_read_seq end
group by n.conversation_id, c.kind, c.name, n.kind
order by min(n.created_at), n.conversation_id, n.kind
limit @max_rows;

-- name: SettleNotificationMails :exec
-- Was der Job vorgemerkt hatte, gehört in keine E-Mail mehr: Sie ist verschickt, das Mitglied ist da oder
-- hat es gelesen.
update notifications
set mail_pending = false,
    mail_claim = null,
    mail_claimed_at = null
where space_id = @space_id
  and member_id = @member_id
  and mail_pending
  and mail_claim = @job_id;

-- name: RemoveOldNotifications :one
-- Über alle Spaces; das Schema beantwortet es über eine eigene Funktion.
select nacho_remove_old_notifications(@created_before, @max_rows)::integer as removed;

-- name: ListVisibleChannelNames :many
-- Die Namen der Channels unter ids, die das Mitglied sehen darf: öffentliche und die, denen es angehört.
select c.id, c.name
from conversations c
where c.space_id = @space_id
  and c.id = any (@ids::uuid[])
  and c.deleted_at is null
  and c.name is not null
  and (c.kind = 'public'
       or exists (select 1 from conversation_members cm
                  where cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id));

-- name: ReleasePushEndpoint :exec
-- Die Adresse gehört dem Browser: Meldet sich dort jemand anderes an, verliert die frühere Session sie.
delete from push_subscriptions
where endpoint = @endpoint
  and session_id <> @session_id;

-- name: SetPushSubscription :one
-- Je Session eine Adresse; dieselbe noch einmal zu nennen ändert nichts.
insert into push_subscriptions (session_id, account_id, endpoint)
values (@session_id, @account_id, @endpoint)
on conflict (session_id) do update
    set endpoint   = excluded.endpoint,
        created_at = case when push_subscriptions.endpoint = excluded.endpoint
                          then push_subscriptions.created_at else now() end
returning endpoint, created_at;

-- name: TrimPushSubscriptions :exec
-- Lässt einem Account die jüngsten keep Adressen.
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
-- Der Push-Dienst kennt die Adresse nicht mehr. Hat der Browser inzwischen eine neue gemeldet, bleibt die.
delete from push_subscriptions
where session_id = @session_id
  and endpoint = @endpoint;

-- name: ListPushSubscriptions :many
-- Wohin ein Push für den Account geht; nichts, wenn er den Kanal abgeschaltet hat, und nichts an eine
-- Session, die abgelaufen ist.
select p.session_id, p.endpoint
from push_subscriptions p
join accounts a on a.id = p.account_id
join sessions s on s.id = p.session_id
where p.account_id = @account_id
  and a.notify_push
  and s.expires_at > now()
order by p.session_id
limit @max_rows;

-- name: DeleteNotificationsOfMember :exec
-- Wer den Space verlässt, sieht seine Benachrichtigungen dort nicht mehr; sie gehen mit.
delete from notifications
where space_id = @space_id
  and member_id = @member_id;
