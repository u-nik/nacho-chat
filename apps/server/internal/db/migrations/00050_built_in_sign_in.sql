-- +goose Up

-- The built-in sign-in (specification 5.3, #155, phase 1): Nacho holds what Keycloak held, next to the rest of an
-- account. Nothing is taken over from Keycloak (decided by the maintainer): no row here is filled from
-- accounts.keycloak_id, and that column stays for one more release, because pods of the previous release read it.

-- An account that the built-in sign-in creates has no user at Keycloak; it gets a placeholder that names none, so that
-- the column stays filled and unique for the previous release.
alter table accounts alter column keycloak_id set default ('built-in:' || gen_random_uuid()::text);

-- When the address of the account was confirmed. Keycloak confirmed every address before the first sign-in, so the
-- accounts so far count as confirmed since this migration, and so does an account that a pod of the previous release
-- creates during the rollout; the built-in sign-in sets the time itself.
alter table accounts add column email_confirmed_at timestamptz not null default now();

-- One account per address (decision 4), without regard to case, among the accounts that are not deleted. Until now
-- the address was a copy of Keycloak's that could lag behind, so that two accounts could carry one address. Whoever
-- runs the installation settles such a pair by hand (docs/operations.md, "Two accounts with one address"); the
-- message names the accounts by their ID, not by the address. An account whose copy gave the address up to another one
-- (auth.Manager while Keycloak runs) carries none until Keycloak tells it its own: an empty address counts for nobody.
-- +goose StatementBegin
do $$
declare
    pair text;
begin
    select string_agg(id::text, ', ' order by id)
    into pair
    from (select a.id, count(*) over (partition by lower(a.email)) as carriers,
                 dense_rank() over (order by lower(a.email)) as address
          from accounts a
          where a.deleted_at is null
            and a.email <> '') carried
    where carriers > 1
    group by address
    order by address
    limit 1;
    if pair is not null then
        raise exception 'accounts % carry the same email address apart from case; settle this by hand before the upgrade (docs/operations.md, "Two accounts with one address")', pair;
    end if;
end $$;
-- +goose StatementEnd
create unique index accounts_email_key on accounts (lower(email)) where deleted_at is null and email <> '';

-- The password of an account and its guard against guessing: failed attempts in a row and the end of the lockout
-- (specification 5.3). password_hash is a PHC string, $argon2id$v=19$m=…,t=…,p=…$salt$hash, with the parameters it
-- was made with. An account without a password, one that only a provider signs in, has no row.
create table account_credentials (
    account_id      uuid primary key references accounts (id) on delete cascade,
    password_hash   text        not null check (password_hash like '$argon2id$%' and length(password_hash) <= 512),
    failed_attempts integer     not null default 0 check (failed_attempts >= 0),
    locked_until    timestamptz,
    changed_at      timestamptz not null default now()
);

-- Which account an identity provider signs in (phase 4): its id from the values and the subject of its tokens. A
-- provider signs in one account per subject, and an account has one identity per provider.
create table account_identities (
    account_id uuid        not null references accounts (id) on delete cascade,
    provider   text        not null check (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
    subject    text        not null check (length(subject) between 1 and 255),
    created_at timestamptz not null default now(),
    primary key (provider, subject),
    unique (account_id, provider)
);

-- The links Nacho sends in emails (specification 5.3). api writes the request for a link in the transaction that asks
-- for it, and worker makes the link when it sends the email: it draws 32 random bytes, stores only their SHA-256 in
-- token_hash and puts the bytes into the email alone, so that no job argument, log line or table holds a link. Until
-- then token_hash is empty, and nothing takes the link. A link holds once and until expires_at, for its purpose and
-- account; one for registering has no account yet and is bound to the address alone. email is where the link goes:
-- the address to register, the account's address, or the new one when it changes; locale the language of the email
-- where no account says it. A new link for the same purpose and account, or for registering the same address,
-- replaces the one before. worker removes expired links with the expired sessions.
create table email_links (
    id         uuid primary key,
    token_hash bytea unique check (octet_length(token_hash) = 32),
    purpose    text        not null check (purpose in ('register', 'set_password', 'reset_password', 'change_email',
                                                       'link_identity')),
    account_id uuid references accounts (id) on delete cascade,
    email      text collate "pg_c_utf8" not null check (length(email) between 3 and 255),
    locale     text        not null check (locale in ('de', 'en')),
    expires_at timestamptz not null,
    created_at timestamptz not null default now(),
    check ((purpose = 'register') = (account_id is null))
);

create unique index email_links_account_purpose_key on email_links (account_id, purpose) where account_id is not null;
create unique index email_links_register_key on email_links (lower(email)) where purpose = 'register';
create index email_links_expires_at_idx on email_links (expires_at);

grant select, insert, update, delete on account_credentials, account_identities, email_links to nacho_app;

-- +goose Down
drop table email_links;
drop table account_identities;
drop table account_credentials;
drop index accounts_email_key;
alter table accounts drop column email_confirmed_at;
alter table accounts alter column keycloak_id drop default;
