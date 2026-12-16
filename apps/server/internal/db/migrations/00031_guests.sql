-- +goose Up

-- Guests (specification 3.3, 3.4): a member with the role guest sees only the conversations they belong to.
-- Every column below has a constant default or none, so the migration rewrites no rows and stays short.

-- Whether guests may address everybody in a channel at once (@channel, @here). It counts only where plain
-- members may do so as well.
alter table spaces add column guests_may_mention_channel boolean not null default false;

-- When the membership of a guest ends: from then on, worker deactivates it (nacho_guests_due). It means
-- nothing for any other role; whoever turns a guest into a member clears it.
alter table memberships add column guest_until timestamptz;

create index memberships_guest_until_idx on memberships (guest_until) where guest_until is not null;
-- The guests of a Space: who hears of a change to a member they share a conversation with, and the numbers of
-- the Space.
create index memberships_guests_idx on memberships (space_id, id) where role = 'guest';

-- The role an invitation gives, and for a guest the end date of the membership it begins.
alter table invitations
    add column role        text not null default 'member' check (role in ('member', 'guest')),
    add column guest_until timestamptz;

-- The channels a guest invitation puts its guest into. A channel that is deleted drops out of every
-- invitation; an invitation that is removed takes its rows along.
create table invitation_channels (
    space_id        uuid not null references spaces (id) on delete cascade,
    invitation_id   uuid not null,
    conversation_id uuid not null,
    primary key (space_id, invitation_id, conversation_id),
    foreign key (space_id, invitation_id) references invitations (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade
);

create index invitation_channels_conversation_idx on invitation_channels (space_id, conversation_id);

alter table invitation_channels enable row level security;

create policy invitation_channels_select on invitation_channels for select
    using (space_id = nacho_space());
create policy invitation_channels_insert on invitation_channels for insert
    with check (space_id = nacho_space());
create policy invitation_channels_delete on invitation_channels for delete
    using (space_id = nacho_space());

grant select, insert, delete on invitation_channels to nacho_app;

-- Guests whose end date has passed and who are still active, across all Spaces that are not deleted: worker
-- deactivates them one by one, each in a transaction of its Space. Returns IDs only.
-- +goose StatementBegin
create function nacho_guests_due(max_rows integer) returns table (space_id uuid, member_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select m.space_id, m.id
        from memberships m
        join spaces s on s.id = m.space_id and s.deleted_at is null
        where m.guest_until <= now()
          and m.role = 'guest'
          and m.status = 'active'
        order by m.guest_until, m.space_id, m.id
        limit max_rows
    $$;
-- +goose StatementEnd

revoke all on function nacho_guests_due(integer) from public;
grant execute on function nacho_guests_due(integer) to nacho_app;

-- +goose Down
drop function nacho_guests_due(integer);
drop table invitation_channels;
alter table invitations drop column guest_until, drop column role;
drop index memberships_guests_idx;
drop index memberships_guest_until_idx;
alter table memberships drop column guest_until;
alter table spaces drop column guests_may_mention_channel;
