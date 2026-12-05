-- +goose Up

-- Threads: Eine Antwort ist eine Nachricht derselben Konversation, die auf ihre Ausgangsnachricht zeigt. Sie
-- zählt in einer eigenen Folge je Thread (seq ab 1), nicht in der der Konversation: Deren Sequenz bleibt
-- lückenlos, und der Zähler für Ungelesenes kennt keine Antworten. Die Ausgangsnachricht führt mit, was der
-- Verlauf neben ihr zeigt: Zahl der Antworten, die jüngste und wer zuletzt geantwortet hat (höchstens fünf).
-- revision zählt jede Änderung an der Zeile: Der Client erkennt daran, welche von zwei Fassungen die neuere
-- ist. kind 'action' ist eine Nachricht in der Form von /me.
alter table messages
    add column thread_root_id uuid,
    add column kind           text        not null default 'text' check (kind in ('text', 'action')),
    add column revision       integer     not null default 1,
    add column reply_count    integer     not null default 0,
    add column last_reply_seq bigint      not null default 0,
    add column last_reply_at  timestamptz,
    add column reply_authors  uuid[]      not null default '{}',
    add constraint messages_thread_root_fkey
        foreign key (space_id, thread_root_id) references messages (space_id, id) on delete cascade;

-- Die Sequenz ist je Folge eindeutig: je Konversation für alles ohne Thread, je Thread für seine Antworten.
alter table messages drop constraint messages_space_id_conversation_id_seq_key;
create unique index messages_seq_key on messages (space_id, conversation_id, seq) where thread_root_id is null;
create unique index messages_thread_seq_key on messages (space_id, thread_root_id, seq) where thread_root_id is not null;

-- Eine Reaction: je Mitglied und Emoji einmal an einer Nachricht.
create table reactions (
    space_id   uuid        not null references spaces (id) on delete cascade,
    message_id uuid        not null,
    emoji      text        not null,
    member_id  uuid        not null,
    created_at timestamptz not null default now(),
    primary key (space_id, message_id, emoji, member_id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- Wen eine Nachricht erwähnt: je Mitglied eine Zeile, und eine ohne Mitglied für @channel und @here, die
-- allen in der Konversation gelten. Die Tabelle ist abgeleitet aus dem Text der Nachricht und dient dem
-- Zählen: conversation_id, thread_root_id, seq und author_id stehen deshalb noch einmal hier. Wird die
-- Nachricht bearbeitet, entstehen ihre Zeilen neu; wird sie gelöscht, entfallen sie.
create table mentions (
    space_id        uuid   not null references spaces (id) on delete cascade,
    id              bigint generated always as identity,
    message_id      uuid   not null,
    conversation_id uuid   not null,
    thread_root_id  uuid,
    seq             bigint not null,
    author_id       uuid   not null,
    member_id       uuid,
    primary key (space_id, id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, author_id) references memberships (space_id, id),
    foreign key (space_id, member_id) references memberships (space_id, id)
);

create index mentions_message_idx on mentions (space_id, message_id);
-- Gezählt wird je Konversation ab dem Lesestand; Antworten in Threads zählen dort nicht.
create index mentions_conversation_idx on mentions (space_id, conversation_id, seq) where thread_root_id is null;

-- Wer einem Thread folgt, mit seinem Lesestand dort: der Sequenznummer der letzten gelesenen Antwort.
create table thread_subscriptions (
    space_id        uuid        not null references spaces (id) on delete cascade,
    root_id         uuid        not null,
    member_id       uuid        not null,
    conversation_id uuid        not null,
    last_read_seq   bigint      not null default 0,
    created_at      timestamptz not null default now(),
    primary key (space_id, root_id, member_id),
    foreign key (space_id, root_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

create index thread_subscriptions_member_idx on thread_subscriptions (space_id, member_id);

-- Von Hand abwesend: Das Mitglied gilt als abwesend, bis es sich wieder aktiv meldet (3.13).
alter table memberships add column away boolean not null default false;

alter table reactions enable row level security;
alter table mentions enable row level security;
alter table thread_subscriptions enable row level security;

create policy reactions_select on reactions for select
    using (space_id = nacho_space());
create policy reactions_insert on reactions for insert
    with check (space_id = nacho_space());
create policy reactions_delete on reactions for delete
    using (space_id = nacho_space());

create policy mentions_select on mentions for select
    using (space_id = nacho_space());
create policy mentions_insert on mentions for insert
    with check (space_id = nacho_space());
create policy mentions_delete on mentions for delete
    using (space_id = nacho_space());

create policy thread_subscriptions_select on thread_subscriptions for select
    using (space_id = nacho_space());
create policy thread_subscriptions_insert on thread_subscriptions for insert
    with check (space_id = nacho_space());
create policy thread_subscriptions_update on thread_subscriptions for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy thread_subscriptions_delete on thread_subscriptions for delete
    using (space_id = nacho_space());

grant select, insert, delete on reactions to nacho_app;
grant select, insert, delete on mentions to nacho_app;
grant select, insert, update, delete on thread_subscriptions to nacho_app;

-- Die Sicht zählt jetzt auch, in wie vielen ungelesenen Nachrichten einer Konversation das Mitglied erwähnt
-- ist, selbst oder mit allen; eigene Nachrichten zählen nicht.
create or replace view own_conversations with (security_barrier = true, security_invoker = false) as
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

-- Über alle Spaces hinweg: wie vielen Threads der Account der Transaktion folgt, in denen es Antworten nach
-- seinem Lesestand gibt. Wie own_conversations liest die Sicht mit den Rechten ihres Eigentümers, zeigt nur
-- Zeilen des Accounts der Transaktion und gibt nur IDs und Zahlen heraus. Ein Thread zählt nur, solange das
-- Mitglied seiner Konversation angehört.
create view own_threads with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, count(*)::bigint as unread
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    join thread_subscriptions ts on ts.space_id = m.space_id and ts.member_id = m.id
    join messages r on r.space_id = ts.space_id and r.id = ts.root_id and r.last_reply_seq > ts.last_read_seq
    join conversations c on c.space_id = r.space_id and c.id = r.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active'
    group by m.space_id, m.id;

grant select on own_threads to nacho_app;

-- +goose Down
drop view own_threads;
drop view own_conversations;
create view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    left join (
        select cm.space_id, cm.member_id, c.id as conversation_id,
               greatest(c.last_seq - cm.last_read_seq, 0) as unread
        from conversation_members cm
        join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
    ) mine on mine.space_id = m.space_id and mine.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active';
grant select on own_conversations to nacho_app;
alter table memberships drop column away;
drop table thread_subscriptions;
drop table mentions;
drop table reactions;
delete from messages where thread_root_id is not null;
drop index messages_thread_seq_key;
drop index messages_seq_key;
alter table messages
    add constraint messages_space_id_conversation_id_seq_key unique (space_id, conversation_id, seq),
    drop constraint messages_thread_root_fkey,
    drop column reply_authors,
    drop column last_reply_at,
    drop column last_reply_seq,
    drop column reply_count,
    drop column revision,
    drop column kind,
    drop column thread_root_id;
