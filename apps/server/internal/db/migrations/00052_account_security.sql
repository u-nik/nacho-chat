-- +goose Up

-- The built-in sign-in, phase 3 (specification 5.3, #155): account security in the settings.

-- A notice to an address that is no longer the account's, such as the old one after a change of address: worker sends it
-- and removes the row, so that no job argument carries the address; it removes one it gives up on too, and what is
-- left after 30 days. kind names the notice.
create table email_notices (
    id         uuid        primary key,
    account_id uuid        not null references accounts (id) on delete cascade,
    email      text collate "pg_c_utf8" not null check (length(email) between 3 and 255),
    kind       text        not null check (kind in ('email_changed')),
    created_at timestamptz not null default now()
);

grant select, insert, delete on email_notices to nacho_app;

-- +goose Down
drop table email_notices;
