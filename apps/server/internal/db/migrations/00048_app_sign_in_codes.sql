-- +goose Up

-- The sign-in of the desktop client (specification 5.3). In the system browser, the person confirms on a page of
-- the installation that the app may sign in; that gives the app a code that holds once and for two minutes. The app
-- exchanges it for a session of its own, together with the verifier whose SHA-256 is the challenge. code_hash is the
-- SHA-256 of the code; the code itself is stored nowhere. A browser's session has at most one code at a time.
create table app_sign_in_codes (
    code_hash  bytea       primary key,
    session_id uuid        not null unique references sessions (id) on delete cascade,
    challenge  bytea       not null,
    expires_at timestamptz not null,
    created_at timestamptz not null default now()
);

create index app_sign_in_codes_expires_at_idx on app_sign_in_codes (expires_at);

grant select, insert, update, delete on app_sign_in_codes to nacho_app;

-- +goose Down
drop table app_sign_in_codes;
