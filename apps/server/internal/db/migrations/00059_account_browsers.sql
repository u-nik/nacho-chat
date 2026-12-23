-- +goose Up

-- The browsers an account is known in (specification 5.3, "Known browsers", #195): one row per browser in which
-- somebody signed in with the password or set it, and which holds a sealed cookie that names the row. Its attempts count
-- here and not in account_credentials, so that wrong passwords from elsewhere do not keep the owner of the account out.
-- The three columns of the count mean what they mean there. A sign-in with the password replaces the row of its browser;
-- a new password and the end of every session remove all rows of the account, and worker those past expires_at.
create table account_browsers (
    id              uuid primary key,
    account_id      uuid        not null references accounts (id) on delete cascade,
    failed_attempts integer     not null default 0 check (failed_attempts >= 0),
    last_failed_at  timestamptz,
    locked_until    timestamptz,
    created_at      timestamptz not null default now(),
    expires_at      timestamptz not null
);

create index account_browsers_account_id_idx on account_browsers (account_id);
create index account_browsers_expires_at_idx on account_browsers (expires_at);

grant select, insert, update, delete on account_browsers to nacho_app;

-- +goose Down
drop table account_browsers;
