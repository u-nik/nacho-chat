-- +goose Up

-- Passkeys as a second factor of the built-in sign-in (specification 5.3). Two tables, not tenant data; no table that
-- exists changes. Pods of the previous release know nothing of them: until the rollout is through, a sign-in that
-- reaches one of them asks an account whose only second factor is a passkey for its password alone.

-- The passkeys of an account. credential_id and public_key come from the authenticator, neither is a secret; sign_count
-- is the counter it reported last, 0 for one that keeps none, and backup_eligible never changes for a passkey: an answer
-- that says otherwise is refused. transports is what the browser is told to look for, name what the person called it.
create table account_passkeys (
    id              uuid        primary key,
    account_id      uuid        not null references accounts (id) on delete cascade,
    credential_id   bytea       not null unique check (octet_length(credential_id) between 1 and 1023),
    public_key      bytea       not null check (octet_length(public_key) between 1 and 4096),
    sign_count      bigint      not null check (sign_count >= 0),
    backup_eligible boolean     not null,
    transports      text[]      not null default '{}',
    name            text        not null,
    created_at      timestamptz not null default now()
);

create index account_passkeys_account_idx on account_passkeys (account_id);

-- The challenges a passkey answered already, as hashes, until they would run out anyway: each counts once.
create table used_passkey_challenges (
    challenge_hash bytea       primary key check (octet_length(challenge_hash) = 32),
    expires_at     timestamptz not null
);

create index used_passkey_challenges_expires_at_idx on used_passkey_challenges (expires_at);

grant select, insert, update, delete on account_passkeys, used_passkey_challenges to nacho_app;

-- +goose Down
drop table used_passkey_challenges;
drop table account_passkeys;
