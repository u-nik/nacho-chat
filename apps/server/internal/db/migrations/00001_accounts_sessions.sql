-- +goose Up

-- Global identity of a person. Keycloak holds the email address, password and second factors; this table
-- only keeps the copy of the address that api reconciles on every token refresh.
create table accounts (
    id          uuid primary key,
    keycloak_id text        not null unique,
    email       text        not null,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

-- Web session of a browser. token_hash is the SHA-256 of the cookie value, refresh_token is encrypted.
-- token_expires_at: from then on api refreshes the token at Keycloak. expires_at: from then on the session is dead.
create table sessions (
    id               uuid primary key,
    token_hash       bytea       not null unique,
    account_id       uuid        not null references accounts (id) on delete cascade,
    refresh_token    bytea       not null,
    token_expires_at timestamptz not null,
    expires_at       timestamptz not null,
    created_at       timestamptz not null default now()
);

create index sessions_account_id_idx on sessions (account_id);
create index sessions_expires_at_idx on sessions (expires_at);

grant select, insert, update on accounts to nacho_app;
grant select, insert, update, delete on sessions to nacho_app;

-- +goose Down
drop table sessions;
drop table accounts;
