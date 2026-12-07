-- +goose Up

-- Bilder von Accounts und Spaces (Spezifikation 5.10): der Avatar eines Accounts und das Icon eines Space
-- als Bild. Der Server rechnet jedes selbst neu, quadratisch und höchstens 256 Pixel breit; gespeichert ist
-- nur dieses Ergebnis, ein JPEG oder, mit durchsichtigen Stellen, ein PNG. So klein liegen sie in der
-- Datenbank und nicht im Objektspeicher: Ein Bild gehört zum Profil wie der Name, entsteht und geht in
-- derselben Transaktion und steht in jeder Sicherung.
-- id wechselt mit jedem neuen Bild und steht in der Adresse, unter der ein Browser es abruft: So darf er
-- es behalten. accounts.avatar_id und spaces.icon_image_id nennen dieselbe id noch einmal, damit keine
-- Liste von Mitgliedern oder Spaces die Tabelle mit den Bildern anfasst; beides schreibt eine Transaktion.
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
