-- +goose Up

-- What a message says that deletes itself (specification 3.7). The text stands here and nowhere else: messages.body is
-- empty, so whatever reads messages, also a pod of the previous release, has nothing to give away. The row goes with
-- the text, when the message is deleted; the message then stays as every deleted one does. readable_seconds is for how
-- long somebody reads the text once they have opened it, ends_at when the message goes for everybody at the latest.
--
-- The references are in the order in which transactions lock those tables: creating them locks each against writing.
create table self_deleting_messages (
    space_id         uuid        not null references spaces (id) on delete cascade,
    message_id       uuid        not null,
    body             text        not null,
    readable_seconds integer     not null check (readable_seconds in (60, 600, 3600, 86400)),
    ends_at          timestamptz not null,
    primary key (space_id, message_id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);

-- What is overdue, across Spaces (nacho_self_deleting_delay).
create index self_deleting_messages_end_idx on self_deleting_messages (ends_at);

-- Who has opened such a message, and when: their time runs from then on. Nobody but the member learns of the row; its
-- author hears how many there are. It goes with the text.
create table message_openings (
    space_id   uuid        not null references spaces (id) on delete cascade,
    message_id uuid        not null,
    member_id  uuid        not null,
    opened_at  timestamptz not null default clock_timestamp(),
    primary key (space_id, message_id, member_id),
    foreign key (space_id, message_id) references self_deleting_messages (space_id, message_id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- What a member has opened, the latest first.
create index message_openings_member_idx on message_openings (space_id, member_id, opened_at desc, message_id desc);

alter table self_deleting_messages enable row level security;
create policy self_deleting_messages_select on self_deleting_messages for select
    using (space_id = nacho_space());
create policy self_deleting_messages_insert on self_deleting_messages for insert
    with check (space_id = nacho_space());
create policy self_deleting_messages_delete on self_deleting_messages for delete
    using (space_id = nacho_space());
grant select, insert, delete on self_deleting_messages to nacho_app;

alter table message_openings enable row level security;
create policy message_openings_select on message_openings for select
    using (space_id = nacho_space());
create policy message_openings_insert on message_openings for insert
    with check (space_id = nacho_space());
grant select, insert on message_openings to nacho_app;

-- Who may open a self-deleting message now, with when they did: the active people who belonged to the conversation when
-- it was sent and still do, without its author, who reads the text as it is. Whatever asks who may open one, or whether
-- anybody is left who may, reads it here.
create view self_deleting_readers with (security_invoker = true) as
    select s.space_id, s.message_id, c.member_id, o.opened_at,
           (o.opened_at + s.readable_seconds * interval '1 second')::timestamptz as readable_until
    from self_deleting_messages s
    join messages m on m.space_id = s.space_id and m.id = s.message_id
    join conversation_members c on c.space_id = m.space_id and c.conversation_id = m.conversation_id
        and c.joined_at <= m.created_at and c.member_id <> m.author_id
    join memberships p on p.space_id = c.space_id and p.id = c.member_id and p.kind = 'person' and p.status = 'active'
    left join message_openings o on o.space_id = s.space_id and o.message_id = s.message_id and o.member_id = c.member_id;
grant select on self_deleting_readers to nacho_app;

-- For how many seconds the self-deleting message that has waited longest should have been gone, 0 without one. The alert
-- on one that is overdue goes by it (specification 4.4). It names no Space; one that is being removed takes its messages
-- along.
-- +goose StatementBegin
create function nacho_self_deleting_delay() returns double precision
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select coalesce(max(extract(epoch from now() - d.ends_at)), 0)::double precision
        from self_deleting_messages d
        join spaces s on s.id = d.space_id and s.purge_started_at is null
        where d.ends_at <= now()
    $$;
revoke all on function nacho_self_deleting_delay() from public;
grant execute on function nacho_self_deleting_delay() to nacho_app;
-- +goose StatementEnd

-- +goose Down
drop function nacho_self_deleting_delay();
drop view self_deleting_readers;
drop table message_openings;
drop table self_deleting_messages;
