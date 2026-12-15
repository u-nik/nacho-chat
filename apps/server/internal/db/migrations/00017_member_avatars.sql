-- +goose Up

-- A picture of one's own per Space (specification 3.1, 5.10): a member shows it in this Space instead of the avatar of
-- their account. Like account_avatars, it is what the server wrote anew, and memberships.avatar_id repeats its id so
-- that no list of members touches the table with the pictures; one transaction writes both. It belongs to the
-- membership: leaving or being removed takes it away, deactivating keeps it.
alter table memberships add column avatar_id uuid;

create table member_avatars (
    space_id   uuid        not null,
    member_id  uuid        not null,
    id         uuid        not null,
    media_type text        not null check (media_type in ('image/jpeg', 'image/png')),
    data       bytea       not null check (octet_length(data) between 1 and 524288),
    created_at timestamptz not null default now(),
    primary key (space_id, member_id),
    foreign key (space_id, member_id) references memberships (space_id, id) on delete cascade
);

alter table member_avatars enable row level security;

create policy member_avatars_select on member_avatars for select
    using (space_id = nacho_space());
create policy member_avatars_insert on member_avatars for insert
    with check (space_id = nacho_space());
create policy member_avatars_update on member_avatars for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy member_avatars_delete on member_avatars for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on member_avatars to nacho_app;

-- +goose Down
drop table member_avatars;
alter table memberships drop column avatar_id;
