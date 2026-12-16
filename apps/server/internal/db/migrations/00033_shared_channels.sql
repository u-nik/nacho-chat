-- +goose Up

-- Shared channels between Spaces (specification 3.27, 5.14). Two Spaces share a channel by each keeping a channel
-- of its own: the two are linked, and a job copies what is said in one into the other. Nothing is read across
-- Spaces while somebody reads: every row below belongs to one Space and carries its space_id like any other.
-- Every column added to an existing table has no default or a constant one, so no row is rewritten.

-- A member of the kind 'external' stands for a person or a bot of the other Space in the channels this Space shares
-- with it: the author of what they wrote and a member of those channels. It has no account and acts in nothing; it
-- keeps the role Member and is never deactivated, as the checks of 00024 already require of every kind but 'person'.
-- Every row there is satisfies the wider check: `not valid` spares the scan under the lock, and every row written from
-- now on is checked (like 00025).
alter table memberships drop constraint memberships_kind_check;
alter table memberships add constraint memberships_kind_check check (kind in ('person', 'bot', 'external')) not valid;

-- The name of the other Space, shown next to an external member wherever the member appears; empty for every other
-- kind. Copied with the member's name and picture.
alter table memberships add column external_space text;

-- Whom an external member stands for: the member of the other Space. peer_account_id is the account of that member when
-- it is a person, so that the account finds its stand-in when it joins this Space itself, and its deletion finds every
-- stand-in to forget (3.27, 3.1); nothing shows it.
create table external_members (
    space_id        uuid not null references spaces (id) on delete cascade,
    member_id       uuid not null,
    peer_space_id   uuid not null,
    peer_member_id  uuid not null,
    peer_account_id uuid,
    -- The person deleted their account: the stand-in keeps no name and no picture, and no copy brings them back.
    forgotten       boolean not null default false,
    primary key (space_id, member_id),
    unique (space_id, peer_space_id, peer_member_id),
    foreign key (space_id, member_id) references memberships (space_id, id) on delete cascade
);

create index external_members_account_idx on external_members (peer_account_id, space_id) where peer_account_id is not null;

-- The link of a conversation of this Space to its copy in the other Space: a channel, or a direct message between a
-- person here and an external member. origin says whether the conversation began here (the channel somebody shared)
-- or was created as the copy. members_seq counts the changes of who belongs to the conversation, peer_members_seq
-- the last count of the other side that has been applied here: a copy of the members that arrives late changes
-- nothing. A link that has ended stays, with ended_at, until the conversation is shared anew.
create table shared_conversations (
    space_id             uuid        not null references spaces (id) on delete cascade,
    conversation_id      uuid        not null,
    peer_space_id        uuid        not null,
    peer_conversation_id uuid        not null,
    peer_space_name      text        not null,
    origin               boolean     not null,
    members_seq          bigint      not null default 0,
    peer_members_seq     bigint      not null default 0,
    created_at           timestamptz not null default now(),
    ended_at             timestamptz,
    primary key (space_id, conversation_id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade
);

create index shared_conversations_peer_idx on shared_conversations (space_id, peer_space_id) where ended_at is null;

-- The revision of the other side's message that has been applied to this one, and which message that is, so that a
-- copy that arrives late does not undo a newer one: a conversation shared anew gets new copies, whose revisions count
-- from the beginning. Empty for every message that is not shared.
alter table messages add column peer_revision integer;
alter table messages add column peer_message_id uuid;

-- Which message here is the copy of which message of the other Space. A copy has an ID of its own, as every message:
-- a conversation shared again with the same Space gets new copies, and a message copied once stays a copy, whoever its
-- author becomes. The ID of the original belongs to the other Space and refers to nothing here. Without message_id the
-- row is a tombstone: the original was deleted before it was copied, and no copy that read it earlier is made after.
create table message_copies (
    space_id        uuid not null references spaces (id) on delete cascade,
    conversation_id uuid not null,
    original_id     uuid not null,
    message_id      uuid,
    peer_space_id   uuid not null,
    primary key (space_id, conversation_id, original_id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);

create unique index message_copies_message_idx on message_copies (space_id, message_id) where message_id is not null;

-- The file of the other Space a file here copies; empty for every other file. A copy is recorded before its object is
-- copied and attached to its message after: one that never gets there is withdrawn like an upload that was never sent.
alter table files add column original_id uuid;

-- An invitation of another Space into a channel of this one: a link for one use, valid for 7 days. Only the hash of
-- its token is stored. A channel has at most one open invitation. Like every table that refers to the members of a
-- Space, the three refer to the Space itself as well: removing it for good deletes them in the same pass, before the
-- members they refer to.
create table channel_invitations (
    space_id          uuid        not null references spaces (id) on delete cascade,
    id                uuid        not null,
    conversation_id   uuid        not null,
    token_hash        bytea       not null unique,
    created_by        uuid        not null,
    created_at        timestamptz not null default now(),
    expires_at        timestamptz not null,
    revoked_at        timestamptz,
    accepted_at       timestamptz,
    accepted_by_space uuid,
    primary key (space_id, id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, created_by) references memberships (space_id, id)
);

create unique index channel_invitations_open_idx on channel_invitations (space_id, conversation_id)
    where revoked_at is null and accepted_at is null;

alter table external_members enable row level security;
alter table message_copies enable row level security;
alter table shared_conversations enable row level security;
alter table channel_invitations enable row level security;

create policy external_members_select on external_members for select
    using (space_id = nacho_space());
create policy external_members_insert on external_members for insert
    with check (space_id = nacho_space());
create policy external_members_update on external_members for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy external_members_delete on external_members for delete
    using (space_id = nacho_space());

create policy message_copies_select on message_copies for select
    using (space_id = nacho_space());
create policy message_copies_insert on message_copies for insert
    with check (space_id = nacho_space());
create policy message_copies_update on message_copies for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy shared_conversations_select on shared_conversations for select
    using (space_id = nacho_space());
create policy shared_conversations_insert on shared_conversations for insert
    with check (space_id = nacho_space());
create policy shared_conversations_update on shared_conversations for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy channel_invitations_select on channel_invitations for select
    using (space_id = nacho_space());
create policy channel_invitations_insert on channel_invitations for insert
    with check (space_id = nacho_space());
create policy channel_invitations_update on channel_invitations for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant select, insert, update, delete on external_members to nacho_app;
grant select, insert, update on shared_conversations to nacho_app;
grant select, insert, update on message_copies to nacho_app;
grant select, insert, update on channel_invitations to nacho_app;

-- What the link of a channel invitation shows to whoever presents its token, before they accept it: the Space and the
-- channel, while the invitation is open, the Space not deleted and the channel neither archived nor deleted nor the
-- main channel nor shared already. Like the tasks of 00002 it runs with the privileges of its owner and shows an invitation only to whoever
-- presents its token.
-- +goose StatementBegin
create function nacho_channel_invitation(presented bytea)
    returns table (space_id uuid, invitation_id uuid, conversation_id uuid, space_name text, space_icon text,
                   channel_name text, expires_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select i.space_id, i.id, i.conversation_id, s.name, s.icon, c.name, i.expires_at
        from channel_invitations i
        join spaces s on s.id = i.space_id and s.deleted_at is null
        join conversations c on c.space_id = i.space_id and c.id = i.conversation_id
        where i.token_hash = presented
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
          and c.kind in ('public', 'private')
          and c.archived_at is null
          and c.deleted_at is null
          and not c.is_main
          and not exists (select 1 from shared_conversations l
                          where l.space_id = i.space_id and l.conversation_id = i.conversation_id
                            and l.ended_at is null)
    $$;
-- +goose StatementEnd

-- Accepting an invitation for the Space of the transaction: the invitation is used up in the same transaction that
-- creates the copy, and returns what the copy needs. A Space does not accept an invitation of its own.
-- +goose StatementBegin
create function nacho_accept_channel_invitation(presented bytea)
    returns table (space_id uuid, conversation_id uuid, space_name text, channel_name text)
    language sql volatile security definer
    set search_path = public, pg_temp
    as $$
        update channel_invitations i
        set accepted_at = now(), accepted_by_space = nacho_space()
        from nacho_channel_invitation(presented) open
        where i.space_id = open.space_id
          and i.id = open.invitation_id
          and i.space_id <> nacho_space()
          -- Checked again on the row as it is once locked: one revoked or accepted meanwhile is used by nobody.
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
        returning open.space_id, open.conversation_id, open.space_name, open.channel_name
    $$;
-- +goose StatementEnd

-- Which of these accounts are active members of the other Space: they take part there, not as members of this
-- Space's copy (3.27). It answers only for a Space the Space of the transaction shares a conversation with, by the
-- other Space's word as well: its link back, or, before it has one, its invitation that this Space accepted. A link
-- that a Space writes into its own rows alone answers nothing.
-- +goose StatementBegin
create function nacho_accounts_in_peer(peer uuid, accounts uuid[])
    returns table (account_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select m.account_id
        from memberships m
        where m.space_id = peer
          and m.account_id = any (accounts)
          and m.status = 'active'
          and exists (select 1 from shared_conversations l
                      where l.space_id = nacho_space() and l.peer_space_id = peer and l.ended_at is null
                        and (exists (select 1 from shared_conversations back
                                     where back.space_id = peer and back.conversation_id = l.peer_conversation_id
                                       and back.peer_space_id = l.space_id and back.peer_conversation_id = l.conversation_id
                                       and back.ended_at is null)
                             or exists (select 1 from channel_invitations i
                                        where i.space_id = peer and i.conversation_id = l.peer_conversation_id
                                          and i.accepted_by_space = l.space_id)))
    $$;
-- +goose StatementEnd

-- The Spaces that hold a stand-in of this account: its deletion has each of them forget it (3.1, 3.27), whether or not
-- the Space the account was a member of still has a link to them. It answers only for an account being deleted, like
-- nacho_delete_account of 00012.
-- +goose StatementBegin
create function nacho_spaces_with_stand_ins_of(account uuid)
    returns table (space_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select distinct e.space_id
        from external_members e
        where e.peer_account_id = account
          and exists (select 1 from accounts a where a.id = account and a.deleted_at is not null)
    $$;
-- +goose StatementEnd

-- Across all Spaces, like nacho_remove_closed_invitations of 00002: invitations into channels that ran out, were revoked
-- or were used before closed_before go, with the hash of their token.
-- +goose StatementBegin
create function nacho_remove_closed_channel_invitations(closed_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with closed as (
            select space_id, id
            from channel_invitations
            where expires_at < closed_before or revoked_at < closed_before or accepted_at < closed_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from channel_invitations i
            using closed
            where i.space_id = closed.space_id and i.id = closed.id
              and (i.expires_at < closed_before or i.revoked_at < closed_before or i.accepted_at < closed_before)
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

revoke all on function nacho_channel_invitation(bytea) from public;
revoke all on function nacho_accept_channel_invitation(bytea) from public;
revoke all on function nacho_accounts_in_peer(uuid, uuid[]) from public;
revoke all on function nacho_spaces_with_stand_ins_of(uuid) from public;
revoke all on function nacho_remove_closed_channel_invitations(timestamptz, integer) from public;
grant execute on function nacho_channel_invitation(bytea) to nacho_app;
grant execute on function nacho_accept_channel_invitation(bytea) to nacho_app;
grant execute on function nacho_accounts_in_peer(uuid, uuid[]) to nacho_app;
grant execute on function nacho_spaces_with_stand_ins_of(uuid) to nacho_app;
grant execute on function nacho_remove_closed_channel_invitations(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_remove_closed_channel_invitations(timestamptz, integer);
drop function nacho_spaces_with_stand_ins_of(uuid);
drop function nacho_accounts_in_peer(uuid, uuid[]);
drop function nacho_accept_channel_invitation(bytea);
drop function nacho_channel_invitation(bytea);
drop table channel_invitations;
alter table files drop column original_id;
drop table message_copies;
alter table messages drop column peer_message_id;
alter table messages drop column peer_revision;
drop table shared_conversations;
drop table external_members;
-- What external members wrote keeps an author: they stay as removed members without an account, in no conversation.
with removed as (
    delete from conversation_members cm
    using memberships m
    where m.space_id = cm.space_id and m.id = cm.member_id and m.kind = 'external'
    returning cm.space_id, cm.conversation_id)
update conversations c
set member_count = c.member_count - r.members
from (select space_id, conversation_id, count(*)::integer as members from removed group by space_id, conversation_id) r
where c.space_id = r.space_id and c.id = r.conversation_id;
update memberships set kind = 'person', status = 'removed' where kind = 'external';
alter table memberships drop column external_space;
alter table memberships drop constraint memberships_kind_check;
alter table memberships add constraint memberships_kind_check check (kind in ('person', 'bot'));
