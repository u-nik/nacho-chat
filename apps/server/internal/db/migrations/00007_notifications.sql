-- +goose Up

-- Wie laut eine Konversation für ein Mitglied ist (Spezifikation 3.14): alles, nur Mentions, stumm. Leer
-- heißt Voreinstellung: in Direktnachrichten alles, in Channels nur Mentions.
alter table conversation_members
    add column notification_level text check (notification_level in ('all', 'mentions', 'muted'));

-- Über welche Kanäle ein Account benachrichtigt werden will: im Browser, per Web Push, per E-Mail.
alter table accounts
    add column notify_browser boolean not null default true,
    add column notify_push    boolean not null default true,
    add column notify_email   boolean not null default true;

-- Worüber ein Mitglied benachrichtigt wurde: je Mitglied und Nachricht höchstens eine Zeile, mit dem Grund.
-- seq und thread_root_id sagen, woran sich „gelesen“ misst: am Lesestand der Konversation oder dem des
-- Threads. mail_pending: Die Zeile gehört noch in eine E-Mail, weil das Mitglied in dem Augenblick an keinem
-- Browser war und E-Mails will; die E-Mail über Ungelesenes nimmt das Zeichen wieder weg. mail_claim: der
-- Job, der die E-Mail schreibt und die Zeile dafür vorgemerkt hat, mail_claimed_at: wann zuletzt. Nur was
-- ein Job vorgemerkt hat, liest er, und nur das gilt danach als gesagt; ein zweiter Job desselben Mitglieds
-- bekommt die Zeile erst, wenn der erste sie lange nicht mehr angefasst hat.
-- Die Zeilen sind flüchtig: Sie gehen mit der Nachricht und werden nach 30 Tagen entfernt.
create table notifications (
    space_id        uuid        not null references spaces (id) on delete cascade,
    member_id       uuid        not null,
    message_id      uuid        not null,
    conversation_id uuid        not null,
    kind            text        not null check (kind in ('direct', 'mention', 'thread', 'message')),
    thread_root_id  uuid,
    seq             bigint      not null,
    mail_pending    boolean     not null default false,
    mail_claim      bigint,
    mail_claimed_at timestamptz,
    created_at      timestamptz not null default now(),
    primary key (space_id, member_id, message_id),
    foreign key (space_id, member_id) references memberships (space_id, id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade
);

create index notifications_message_idx on notifications (space_id, message_id);
create index notifications_conversation_idx on notifications (space_id, conversation_id);
create index notifications_created_at_idx on notifications (created_at);

alter table notifications enable row level security;

create policy notifications_select on notifications for select
    using (space_id = nacho_space());
create policy notifications_insert on notifications for insert
    with check (space_id = nacho_space());
create policy notifications_update on notifications for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy notifications_delete on notifications for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on notifications to nacho_app;

-- Wohin Web Push geht: die Adresse, die der Push-Dienst eines Browsers für ihn vergeben hat. Sie gehört zur
-- Session dieses Browsers, höchstens eine je Session, und endet mit ihr: Wer abgemeldet ist, bekommt nichts
-- mehr. Eine Nutzlast schickt der Server nicht; die Schlüssel des Browsers dafür speichert er deshalb nicht
-- (Spezifikation 3.14).
create table push_subscriptions (
    session_id uuid primary key references sessions (id) on delete cascade,
    account_id uuid        not null references accounts (id) on delete cascade,
    endpoint   text        not null unique,
    created_at timestamptz not null default now()
);

create index push_subscriptions_account_idx on push_subscriptions (account_id);

grant select, insert, update, delete on push_subscriptions to nacho_app;

-- Eine stumme Konversation zählt nicht mehr zum Ungelesenen des Space; Mentions dort zählen weiter. muted
-- sagt, dass die Zeile eine stumme Konversation ist: Ein Client, der die Zähler eines Space fortschreibt,
-- ohne dessen Konversationen zu kennen, erfährt so, dass er das dort nicht kann.
create or replace view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread,
           coalesce(mine.mentions, 0)::bigint as mentions, coalesce(mine.muted, false) as muted
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    left join (
        select cm.space_id, cm.member_id, c.id as conversation_id,
               case when cm.notification_level = 'muted' then 0
                    else greatest(c.last_seq - cm.last_read_seq, 0) end as unread,
               cm.notification_level is not distinct from 'muted' as muted,
               (select count(distinct x.message_id)
                from mentions x
                where x.space_id = cm.space_id
                  and x.conversation_id = cm.conversation_id
                  and x.thread_root_id is null
                  and x.seq > cm.last_read_seq
                  and x.author_id <> cm.member_id
                  and (x.member_id = cm.member_id or x.member_id is null)) as mentions
        from conversation_members cm
        join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
    ) mine on mine.space_id = m.space_id and mine.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active';

-- Über alle Spaces hinweg: worüber der Account der Transaktion benachrichtigt wurde und was er davon noch
-- nicht gelesen hat. Der Service Worker eines Browsers fragt danach, wenn ihn ein Push weckt. Wie
-- own_conversations liest die Sicht mit den Rechten ihres Eigentümers, zeigt nur Zeilen des Accounts der
-- Transaktion und gibt nur IDs heraus. Eine Benachrichtigung zählt nur, solange es die Nachricht gibt, das
-- Mitglied der Konversation angehört, sie nicht stumm gestellt hat und, bei einer Antwort, dem Thread folgt.
create view own_notifications with (security_barrier = true, security_invoker = false) as
    select n.space_id, n.member_id, n.conversation_id, n.message_id, n.kind, n.created_at
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    join notifications n on n.space_id = m.space_id and n.member_id = m.id
    join messages msg on msg.space_id = n.space_id and msg.id = n.message_id and msg.deleted_at is null
    join conversations c on c.space_id = n.space_id and c.id = n.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = n.space_id and cm.conversation_id = n.conversation_id and cm.member_id = n.member_id
    left join thread_subscriptions ts
      on ts.space_id = n.space_id and ts.root_id = n.thread_root_id and ts.member_id = n.member_id
    where m.account_id = nacho_account()
      and m.status = 'active'
      and cm.notification_level is distinct from 'muted'
      and case when n.thread_root_id is null then n.seq > cm.last_read_seq
               else ts.root_id is not null and n.seq > ts.last_read_seq end;

grant select on own_notifications to nacho_app;

-- Entfernt über alle Spaces hinweg Benachrichtigungen, die älter sind als created_before, höchstens max_rows
-- je Aufruf, und gibt zurück, wie viele es waren. Die Funktion sperrt keinen Space; Zeilen, die jemand hält,
-- übergeht sie.
-- +goose StatementBegin
create function nacho_remove_old_notifications(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with old as (
            select space_id, member_id, message_id
            from notifications
            where created_at < created_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from notifications n
            using old
            where n.space_id = old.space_id and n.member_id = old.member_id and n.message_id = old.message_id
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

revoke all on function nacho_remove_old_notifications(timestamptz, integer) from public;
grant execute on function nacho_remove_old_notifications(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_remove_old_notifications(timestamptz, integer);
drop view own_notifications;
-- Eine Sicht verliert mit `create or replace` keine Spalte: Sie wird neu angelegt.
drop view own_conversations;
create view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread,
           coalesce(mine.mentions, 0)::bigint as mentions
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    left join (
        select cm.space_id, cm.member_id, c.id as conversation_id,
               greatest(c.last_seq - cm.last_read_seq, 0) as unread,
               (select count(distinct x.message_id)
                from mentions x
                where x.space_id = cm.space_id
                  and x.conversation_id = cm.conversation_id
                  and x.thread_root_id is null
                  and x.seq > cm.last_read_seq
                  and x.author_id <> cm.member_id
                  and (x.member_id = cm.member_id or x.member_id is null)) as mentions
        from conversation_members cm
        join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
    ) mine on mine.space_id = m.space_id and mine.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active';
grant select on own_conversations to nacho_app;
drop table push_subscriptions;
drop table notifications;
alter table accounts
    drop column notify_email,
    drop column notify_push,
    drop column notify_browser;
alter table conversation_members drop column notification_level;
