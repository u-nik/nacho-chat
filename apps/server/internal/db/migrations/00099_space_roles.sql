-- +goose Up

-- The role of the Space a member has, null without one. memberships.role keeps its four values and is 'member' then, so
-- that a pod of the previous release takes them for a plain member; role_id counts only together with it. The column
-- comes first: a request reads its membership and then changes the Space, and the migration takes the two in that order as
-- well, since the table below refers to spaces.
alter table memberships add column role_id uuid;

-- Roles a Space makes for itself (specification 3.3): a name, and the permissions that go with it. A name is there once
-- per Space, regardless of case. A permission the server does not know counts for nothing.
create table space_roles (
    space_id    uuid        not null references spaces (id) on delete cascade,
    id          uuid        not null,
    name        text        not null,
    description text        not null default '',
    permissions text[]      not null default '{}',
    version     integer     not null default 1,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now(),
    primary key (space_id, id)
);

create unique index space_roles_name_key on space_roles (space_id, lower(name collate "pg_c_utf8"));

-- No role is deleted while somebody has it: the application takes it from them in the same transaction.
alter table memberships add constraint memberships_role_id_fkey
    foreign key (space_id, role_id) references space_roles (space_id, id);
create index memberships_role_id_idx on memberships (space_id, role_id) where role_id is not null;

-- Whoever becomes owner, admin or guest, or no longer belongs to the Space, has no role of the Space from then on, whoever
-- writes it: a pod of the previous release does not know the column, and what it left there would come back to life with
-- the next change to a member, or with the next invitation.
-- +goose StatementBegin
create function nacho_forget_space_role() returns trigger
    language plpgsql
    as $$
begin
    new.role_id := null;
    return new;
end $$;
-- +goose StatementEnd

create trigger memberships_forget_space_role
    before update of role, status on memberships
    for each row
    when (new.role_id is not null and (new.role <> 'member' or new.status = 'removed'))
    execute function nacho_forget_space_role();

alter table space_roles enable row level security;

-- Beyond the Space of the transaction, an account sees the role it has itself in each of its Spaces: what it may there is
-- part of the list of its Spaces.
create policy space_roles_select on space_roles for select
    using (space_id = nacho_space()
        or exists (select 1 from memberships m
                   where m.space_id = space_roles.space_id and m.role_id = space_roles.id
                     and m.account_id = nacho_account() and m.status = 'active'));
create policy space_roles_insert on space_roles for insert
    with check (space_id = nacho_space());
create policy space_roles_update on space_roles for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy space_roles_delete on space_roles for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on space_roles to nacho_app;

-- +goose Down
drop trigger memberships_forget_space_role on memberships;
drop function nacho_forget_space_role();
drop policy space_roles_select on space_roles;
alter table memberships drop column role_id;
drop table space_roles;
