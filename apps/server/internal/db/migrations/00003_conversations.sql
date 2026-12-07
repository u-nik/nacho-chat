-- +goose Up

-- A conversation: channel (public or private) or direct message (between two or as a group).
-- Channels carry a name, direct messages the key of their participants: between the same participants there
-- is exactly one per Space. last_seq is the sequence number of the newest message, member_count the number of
-- rows in conversation_members; the application maintains both in the transaction of the change. version is
-- the ETag. A deleted channel carries deleted_at until a job removes it together with its messages.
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
    -- Member ID; empty for the main channel of a Space that the migration created.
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
    -- Default channels are public and neither archived nor deleted; the main channel is one of them.
    check (not is_default or (kind = 'public' and archived_at is null and deleted_at is null)),
    check (not is_main or is_default)
);

create unique index conversations_name_key on conversations (space_id, name) where name is not null and deleted_at is null;
create unique index conversations_dm_key on conversations (space_id, dm_key) where dm_key is not null;
create unique index conversations_main_key on conversations (space_id) where is_main;

-- A member in a conversation. last_read_seq is the read state: the sequence number of the last read
-- message. The reference to the Space is there separately, although the one to the conversation includes
-- it: when a Space is removed for good, all its rows go in the same step, before PostgreSQL checks whether
-- anything still points to its members.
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

-- A message. id is a UUIDv7, seq is gapless per conversation. The client assigns client_id: sending the
-- same message a second time does not create a second one. A deleted message stays as a row without text,
-- so that the sequence stays gapless.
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

-- Every existing Space gets its main channel, to which all members belong. The application creates new
-- Spaces with one.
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
-- Only what is marked as deleted can be removed for good.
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

-- Across all Spaces: in which conversations the account of the transaction is a member and how much it has not
-- read there. The counters in the Space switcher come from this, and realtime learns which events a connection
-- gets. The view reads past the policies above with the privileges of its owner, only returns IDs and counts
-- and only shows rows of the account of the transaction; security_barrier keeps conditions of the caller away
-- from the other rows. A Space without a conversation appears with an empty conversation_id; deleted Spaces
-- and ended or deactivated memberships do not appear.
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
