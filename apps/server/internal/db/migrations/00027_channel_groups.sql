-- +goose Up

-- Channel groups of one's own (specification 3.24): a member sorts their channels into groups in the sidebar. A
-- group belongs to the membership, like its colors: nobody else sees it, leaving the Space takes it away,
-- deactivating keeps it. position is its place among the member's groups, collapsed how the sidebar shows it on
-- every device.
create table channel_groups (
    space_id  uuid    not null references spaces (id) on delete cascade,
    id        uuid    not null,
    member_id uuid    not null,
    name      text    not null,
    position  integer not null,
    collapsed boolean not null default false,
    primary key (space_id, id),
    -- What the entries refer to: a channel goes only into a group of the same member.
    unique (space_id, member_id, id),
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- The channels in a group, in the member's order. The primary key puts a channel into one group of the member at
-- most. The row refers to the member's membership in the channel: leaving the channel, being removed from it and
-- the purge of a deleted channel take it out of its group, whichever way they go.
create table channel_group_entries (
    space_id        uuid    not null references spaces (id) on delete cascade,
    member_id       uuid    not null,
    conversation_id uuid    not null,
    group_id        uuid    not null,
    position        integer not null,
    primary key (space_id, member_id, conversation_id),
    foreign key (space_id, member_id, group_id) references channel_groups (space_id, member_id, id) on delete cascade,
    foreign key (space_id, conversation_id, member_id)
        references conversation_members (space_id, conversation_id, member_id) on delete cascade
);

alter table channel_groups enable row level security;
alter table channel_group_entries enable row level security;

create policy channel_groups_select on channel_groups for select
    using (space_id = nacho_space());
create policy channel_groups_insert on channel_groups for insert
    with check (space_id = nacho_space());
create policy channel_groups_update on channel_groups for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy channel_groups_delete on channel_groups for delete
    using (space_id = nacho_space());

create policy channel_group_entries_select on channel_group_entries for select
    using (space_id = nacho_space());
create policy channel_group_entries_insert on channel_group_entries for insert
    with check (space_id = nacho_space());
create policy channel_group_entries_update on channel_group_entries for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy channel_group_entries_delete on channel_group_entries for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on channel_groups to nacho_app;
grant select, insert, update, delete on channel_group_entries to nacho_app;

-- +goose Down
drop table channel_group_entries;
drop table channel_groups;
