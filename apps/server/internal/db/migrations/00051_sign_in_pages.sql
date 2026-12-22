-- +goose Up

-- The built-in sign-in, phase 2 (specification 5.3, #155): what registration, sign-in and recovery need besides the
-- tables of 00050.

-- Solved challenges of the captcha, by the signature of the challenge, until it expires: a solution counts once per
-- installation, whichever pod checks it. worker removes them once they have expired.
create table captcha_solutions (
    signature  bytea       primary key check (octet_length(signature) = 32),
    expires_at timestamptz not null
);

create index captcha_solutions_expires_at_idx on captcha_solutions (expires_at);

-- How many emails of the sign-in went to an address since window_started_at: at most five an hour. The address is
-- kept as the SHA-256 of its lower case, so that the table names nobody who never registered; worker removes a row
-- once its hour has passed.
create table email_sends (
    address_hash      bytea       primary key check (octet_length(address_hash) = 32),
    window_started_at timestamptz not null,
    sent              integer     not null check (sent >= 0)
);

create index email_sends_window_started_at_idx on email_sends (window_started_at);

-- One-time codes of an account (RFC 6238): the secret, sealed with the application's keys (internal/secret), and the
-- last 30 seconds whose code it took, so that each code counts once. The settings set them up (phase 3); the sign-in
-- asks for them.
create table account_totp (
    account_id uuid        primary key references accounts (id) on delete cascade,
    secret     bytea       not null,
    last_step  bigint      not null default 0,
    created_at timestamptz not null default now()
);

-- The recovery codes that come with one-time codes: only their hash, and when each was used.
create table account_recovery_codes (
    account_id uuid        not null references accounts (id) on delete cascade,
    code_hash  bytea       not null check (octet_length(code_hash) = 32),
    used_at    timestamptz,
    created_at timestamptz not null default now(),
    primary key (account_id, code_hash)
);

grant select, insert, update, delete on captcha_solutions, email_sends, account_totp, account_recovery_codes to nacho_app;

-- When the last failed attempt counted: twelve hours after it, the count starts over, as Keycloak's realm forgot failures
-- (specification 5.3).
alter table account_credentials add column last_failed_at timestamptz;

-- +goose Down
alter table account_credentials drop column last_failed_at;
drop table account_recovery_codes;
drop table account_totp;
drop table email_sends;
drop table captcha_solutions;
