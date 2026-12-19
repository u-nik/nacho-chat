-- +goose Up

-- Settings of the web client that a person keeps with their account for all of their devices (specification 3.16),
-- such as their own keyboard shortcuts once they sync them. The server stores the value as it came, without spaces,
-- and never reads it: json keeps it as written, where jsonb would reorder it. version is the ETag of the key. The
-- settings go with the account; the export of a Space knows nothing of them.
create table client_settings (
    account_id uuid        not null references accounts (id) on delete cascade,
    key        text        not null,
    value      json        not null,
    version    integer     not null default 1,
    updated_at timestamptz not null default now(),
    primary key (account_id, key)
);

grant select, insert, update, delete on client_settings to nacho_app;

-- +goose Down
drop table client_settings;
