-- +goose Up

-- Eine Konversation: Channel (öffentlich oder privat) oder Direktnachricht (zu zweit oder als Gruppe).
-- Channels tragen einen Namen, Direktnachrichten den Schlüssel ihrer Teilnehmer: Zwischen denselben gibt es
-- je Space genau eine. last_seq ist die Sequenznummer der jüngsten Nachricht, member_count die Zahl der
-- Zeilen in conversation_members; beide pflegt die Anwendung in der Transaktion der Änderung. version ist das
-- ETag. Ein gelöschter Channel trägt deleted_at, bis ein Job ihn samt Nachrichten entfernt.
create table conversations (
    space_id     uuid        not null references spaces (id) on delete cascade,
    id           uuid        not null,
    kind         text        not null check (kind in ('public', 'private', 'dm', 'group_dm')),
    name         text,
    topic        text        not null default '',
    description  text        not null default '',
    is_default   boolean     not null default false,
    is_main      boolean     not null default false,
    dm_key       text,
    -- Mitglieds-ID; leer beim Haupt-Channel eines Space, den die Migration angelegt hat.
    created_by   uuid,
    version      integer     not null default 1,
    last_seq     bigint      not null default 0,
    member_count integer     not null default 0,
    archived_at  timestamptz,
    deleted_at   timestamptz,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    primary key (space_id, id),
    foreign key (space_id, created_by) references memberships (space_id, id),
    check ((kind in ('public', 'private')) = (name is not null)),
    check ((kind in ('dm', 'group_dm')) = (dm_key is not null)),
    -- Standard-Channels sind öffentlich und weder archiviert noch gelöscht; der Haupt-Channel ist einer von ihnen.
    check (not is_default or (kind = 'public' and archived_at is null and deleted_at is null)),
    check (not is_main or is_default)
);

create unique index conversations_name_key on conversations (space_id, name) where name is not null and deleted_at is null;
create unique index conversations_dm_key on conversations (space_id, dm_key) where dm_key is not null;
create unique index conversations_main_key on conversations (space_id) where is_main;

-- Ein Mitglied in einer Konversation. last_read_seq ist der Lesestand: die Sequenznummer der letzten
-- gelesenen Nachricht. Der Verweis auf den Space steht eigens da, obwohl der auf die Konversation ihn
-- einschließt: Wird ein Space endgültig entfernt, gehen so alle seine Zeilen im selben Schritt, bevor
-- PostgreSQL prüft, ob noch etwas auf seine Mitglieder zeigt.
create table conversation_members (
    space_id        uuid        not null references spaces (id) on delete cascade,
    conversation_id uuid        not null,
    member_id       uuid        not null,
    last_read_seq   bigint      not null default 0,
    joined_at       timestamptz not null default now(),
    primary key (space_id, conversation_id, member_id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

create index conversation_members_member_idx on conversation_members (space_id, member_id);

-- Eine Nachricht. id ist eine UUIDv7, seq je Konversation lückenlos. client_id vergibt der Client: Dieselbe
-- Nachricht ein zweites Mal zu senden legt keine zweite an. Eine gelöschte Nachricht bleibt als Zeile ohne
-- Text stehen, damit die Sequenz lückenlos bleibt.
create table messages (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    conversation_id uuid        not null,
    seq             bigint      not null,
    author_id       uuid        not null,
    client_id       uuid        not null,
    body            text        not null,
    edited_at       timestamptz,
    deleted_at      timestamptz,
    created_at      timestamptz not null default now(),
    primary key (space_id, id),
    unique (space_id, conversation_id, seq),
    unique (space_id, conversation_id, author_id, client_id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, author_id) references memberships (space_id, id)
);

-- Jeder bestehende Space bekommt seinen Haupt-Channel, dem alle Mitglieder angehören. Neue Spaces legt die
-- Anwendung mit einem an.
insert into conversations (space_id, id, kind, name, is_default, is_main, member_count)
select s.id, gen_random_uuid(), 'public', 'general', true, true,
       (select count(*) from memberships m where m.space_id = s.id and m.status in ('active', 'deactivated'))
from spaces s;

insert into conversation_members (space_id, conversation_id, member_id)
select c.space_id, c.id, m.id
from conversations c
join memberships m on m.space_id = c.space_id and m.status in ('active', 'deactivated')
where c.is_main;

alter table conversations enable row level security;
alter table conversation_members enable row level security;
alter table messages enable row level security;

create policy conversations_select on conversations for select
    using (space_id = nacho_space());
create policy conversations_insert on conversations for insert
    with check (space_id = nacho_space());
create policy conversations_update on conversations for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
-- Endgültig entfernen lässt sich nur, was als gelöscht markiert ist.
create policy conversations_delete on conversations for delete
    using (space_id = nacho_space() and deleted_at is not null);

create policy conversation_members_select on conversation_members for select
    using (space_id = nacho_space());
create policy conversation_members_insert on conversation_members for insert
    with check (space_id = nacho_space());
create policy conversation_members_update on conversation_members for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy conversation_members_delete on conversation_members for delete
    using (space_id = nacho_space());

create policy messages_select on messages for select
    using (space_id = nacho_space());
create policy messages_insert on messages for insert
    with check (space_id = nacho_space());
create policy messages_update on messages for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

-- Über alle Spaces hinweg: in welchen Konversationen der Account der Transaktion Mitglied ist und wie viel er
-- dort nicht gelesen hat. Daraus entstehen die Zähler im Space-Switcher, und realtime erfährt, welche Events
-- eine Verbindung bekommt. Die Sicht liest mit den Rechten ihres Eigentümers an den Regeln oben vorbei, gibt
-- nur IDs und Zahlen heraus und zeigt nur Zeilen des Accounts der Transaktion; security_barrier hält
-- Bedingungen des Aufrufers von den übrigen Zeilen fern. Ein Space ohne Konversation erscheint mit leerer
-- conversation_id; gelöschte Spaces und beendete oder deaktivierte Mitgliedschaften erscheinen nicht.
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

grant select, insert, update, delete on conversations to nacho_app;
grant select, insert, update, delete on conversation_members to nacho_app;
grant select, insert, update on messages to nacho_app;

-- +goose Down
drop view own_conversations;
drop table messages;
drop table conversation_members;
drop table conversations;
