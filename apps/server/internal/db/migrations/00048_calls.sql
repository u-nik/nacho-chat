-- +goose Up

-- Audio and video calls (specification 3.29, 5.15). A call belongs to a conversation, which runs at most one at a time;
-- the media server carries what is said and shown, the database only who started it, when, who took part, and when it
-- ended. Its entry in the history is a message of the kind 'call', written when the call starts and changed when it
-- ends (message_id). Every column of an existing table that changes has no default or a constant one, so no row is
-- rewritten.
create table calls (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    conversation_id uuid        not null,
    message_id      uuid        not null,
    started_by      uuid        not null,
    started_at      timestamptz not null default now(),
    ended_at        timestamptz,
    primary key (space_id, id),
    unique (space_id, message_id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, started_by) references memberships (space_id, id)
);

-- One call runs in a conversation at a time: a second start joins the first.
create unique index calls_running_idx on calls (space_id, conversation_id) where ended_at is null;

-- Who took part in a call: a row from the first time somebody joined. present says whether they are in it now, and
-- session which connection of theirs the media server knows: who joins again after a lost connection comes back with a
-- new one, and the report that the old one left must not take them out. changed_at is when the media server reported
-- the last change; it ends the call at the last departure.
create table call_participants (
    space_id   uuid        not null references spaces (id) on delete cascade,
    call_id    uuid        not null,
    member_id  uuid        not null,
    session    text        not null,
    present    boolean     not null,
    joined_at  timestamptz not null,
    changed_at timestamptz not null,
    primary key (space_id, call_id, member_id),
    foreign key (space_id, call_id) references calls (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- Who of a member is in a call now, for taking them out when they leave the conversation or the Space.
create index call_participants_member_idx on call_participants (space_id, member_id) where present;

alter table calls enable row level security;
alter table call_participants enable row level security;

create policy calls_select on calls for select
    using (space_id = nacho_space());
create policy calls_insert on calls for insert
    with check (space_id = nacho_space());
create policy calls_update on calls for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy call_participants_select on call_participants for select
    using (space_id = nacho_space());
create policy call_participants_insert on call_participants for insert
    with check (space_id = nacho_space());
create policy call_participants_update on call_participants for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant select, insert, update on calls to nacho_app;
grant select, insert, update on call_participants to nacho_app;

-- The entry of a call in the history. Every row there is satisfies the wider check: `not valid` spares the scan under
-- the lock, and every row written from now on is checked (like 00033).
alter table messages drop constraint messages_kind_check;
alter table messages add constraint messages_kind_check check (kind in ('text', 'action', 'call')) not valid;

-- +goose Down
-- The entries of calls stay as messages without text.
update messages set kind = 'text' where kind = 'call';
alter table messages drop constraint messages_kind_check;
alter table messages add constraint messages_kind_check check (kind in ('text', 'action'));
drop table call_participants;
drop table calls;
