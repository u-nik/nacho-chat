-- +goose Up

-- User groups (specification 3.21): a handle that a message mentions, a name, a description and members. The
-- handle follows the rules of a channel name and is unique among the groups of the Space; channels and groups do
-- not share names. created_by is whoever created the group: with members_may_manage_groups, a member manages the
-- groups they created.
create table user_groups (
    space_id    uuid        not null references spaces (id) on delete cascade,
    id          uuid        not null,
    handle      text        not null,
    name        text        not null,
    description text        not null default '',
    created_by  uuid        not null,
    version     integer     not null default 1,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now(),
    primary key (space_id, id),
    unique (space_id, handle),
    foreign key (space_id, created_by) references memberships (space_id, id)
);

-- Who belongs to a group. Only active members are added; whoever leaves the Space or is removed leaves its
-- groups, a deactivated member stays and counts for nothing.
create table user_group_members (
    space_id  uuid        not null references spaces (id) on delete cascade,
    group_id  uuid        not null,
    member_id uuid        not null,
    added_at  timestamptz not null default now(),
    primary key (space_id, group_id, member_id),
    foreign key (space_id, group_id) references user_groups (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- Leaving the Space removes the member from every group at once.
create index user_group_members_member_idx on user_group_members (space_id, member_id);

alter table user_groups enable row level security;
alter table user_group_members enable row level security;

create policy user_groups_select on user_groups for select
    using (space_id = nacho_space());
create policy user_groups_insert on user_groups for insert
    with check (space_id = nacho_space());
create policy user_groups_update on user_groups for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy user_groups_delete on user_groups for delete
    using (space_id = nacho_space());

create policy user_group_members_select on user_group_members for select
    using (space_id = nacho_space());
create policy user_group_members_insert on user_group_members for insert
    with check (space_id = nacho_space());
create policy user_group_members_delete on user_group_members for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on user_groups to nacho_app;
grant select, insert, delete on user_group_members to nacho_app;

-- Members without the admin role may create groups and manage the ones they created (3.15).
alter table spaces add column members_may_manage_groups boolean not null default false;

-- The group through which a row of mentions came: a group mention writes one row per member of the group who
-- belongs to the conversation, at the moment of sending, so that later changes to the group do not rewrite the
-- past. An edit keeps the rows of the groups the text still mentions. No foreign key: the rows of a deleted
-- group stay. Null for a mention by name and for everyone.
alter table mentions add column group_id uuid;

-- A reply notifies the members of a group it mentions who belong to the conversation without making them follow
-- the thread (3.14). Only who follows has a read state there; such a notification therefore counts as unread
-- until the member reads the thread, which deletes it. Rows from before this column are false.
alter table notifications add column not_following boolean not null default false;

-- The columns and privileges of the view stay: pods of the previous release read it unchanged.
create or replace view own_notifications with (security_barrier = true, security_invoker = false) as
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
               when ts.root_id is not null then n.seq > ts.last_read_seq
               else n.not_following end;

-- +goose Down
create or replace view own_notifications with (security_barrier = true, security_invoker = false) as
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
alter table notifications drop column not_following;
alter table mentions drop column group_id;
alter table spaces drop column members_may_manage_groups;
drop table user_group_members;
drop table user_groups;
