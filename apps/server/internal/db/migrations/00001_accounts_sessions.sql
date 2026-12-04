-- +goose Up

-- Globale Identität einer Person. E-Mail-Adresse, Passwort und zweite Faktoren hält Keycloak; hier steht
-- nur die Kopie der Adresse, die api bei jeder Token-Erneuerung abgleicht.
create table accounts (
    id          uuid primary key,
    keycloak_id text        not null unique,
    email       text        not null,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

-- Web-Session eines Browsers. token_hash ist der SHA-256 des Cookie-Werts, refresh_token ist verschlüsselt.
-- token_expires_at: ab dann erneuert api das Token bei Keycloak. expires_at: ab dann ist die Session tot.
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
