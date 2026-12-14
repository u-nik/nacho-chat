-- +goose Up

-- Whether the sidebar shows the sections "Channels" and "Direct messages" collapsed (specification 3.24), stored the
-- way a channel group's is: with the membership, on every device of the member, and seen by nobody else. Leaving the
-- Space takes it away, deactivating keeps it. A section without a row is expanded.
create table sidebar_sections (
    space_id  uuid    not null references spaces (id) on delete cascade,
    member_id uuid    not null,
    section   text    not null check (section in ('channels', 'directs')),
    collapsed boolean not null default false,
    primary key (space_id, member_id, section),
    foreign key (space_id, member_id) references memberships (space_id, id)
);

alter table sidebar_sections enable row level security;

create policy sidebar_sections_select on sidebar_sections for select
    using (space_id = nacho_space());
create policy sidebar_sections_insert on sidebar_sections for insert
    with check (space_id = nacho_space());
create policy sidebar_sections_update on sidebar_sections for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy sidebar_sections_delete on sidebar_sections for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on sidebar_sections to nacho_app;

-- +goose Down
drop table sidebar_sections;
