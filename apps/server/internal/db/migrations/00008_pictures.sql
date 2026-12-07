-- +goose Up

-- Images of accounts and Spaces (specification 5.10): the avatar of an account and the icon of a Space as an
-- image. The server re-encodes each one itself, square and at most 256 pixels wide; only this result is
-- stored, a JPEG or, with transparent areas, a PNG. This small, they live in the database and not in object
-- storage: an image belongs to the profile like the name, is created and removed in the same transaction and
-- is in every backup.
-- id changes with every new image and is part of the address a browser fetches it from: so the browser may
-- keep it. accounts.avatar_id and spaces.icon_image_id repeat the same id, so that no list of members or
-- Spaces touches the table with the images; one transaction writes both.
alter table accounts add column avatar_id uuid;

create table account_avatars (
    account_id uuid        primary key references accounts (id) on delete cascade,
    id         uuid        not null,
    media_type text        not null check (media_type in ('image/jpeg', 'image/png')),
    data       bytea       not null check (octet_length(data) between 1 and 524288),
    created_at timestamptz not null default now()
);

grant select, insert, update, delete on account_avatars to nacho_app;

alter table spaces add column icon_image_id uuid;

create table space_icons (
    space_id   uuid        primary key references spaces (id) on delete cascade,
    id         uuid        not null,
    media_type text        not null check (media_type in ('image/jpeg', 'image/png')),
    data       bytea       not null check (octet_length(data) between 1 and 524288),
    created_at timestamptz not null default now()
);

alter table space_icons enable row level security;

create policy space_icons_select on space_icons for select
    using (space_id = nacho_space());
create policy space_icons_insert on space_icons for insert
    with check (space_id = nacho_space());
create policy space_icons_update on space_icons for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy space_icons_delete on space_icons for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on space_icons to nacho_app;

-- +goose Down
drop table space_icons;
alter table spaces drop column icon_image_id;
drop table account_avatars;
alter table accounts drop column avatar_id;
