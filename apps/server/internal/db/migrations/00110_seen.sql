-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00018. The migration changes accounts, spaces and conversation_members, and a
-- request of the previous release can hold one of them while it waits for another: in one transaction the migration would
-- wait for that request while holding what it waits for, and PostgreSQL would abort one of the two. Every statement can
-- therefore run again: a pod that dies halfway leaves no version behind, and the next one starts from the top.

-- +goose Up

-- Whether the person shows others that they have seen their direct messages, and sees it of them (specification 3.13).
-- seen_resets counts how often they switched it off.
alter table accounts
    add column if not exists show_seen boolean not null default true,
    add column if not exists seen_resets integer not null default 0;

-- The same for a whole Space.
alter table spaces
    add column if not exists show_seen boolean not null default true,
    add column if not exists seen_resets integer not null default 0;

-- Up to which message the member has seen a direct message, apart from the read state, which goes back and forth by hand:
-- this number only grows. seen_of names, per other participant, the newest message of theirs among those seen, because
-- each of them learns of nothing but their own. Both count only as long as seen_resets is the sum of the two counters
-- above: whoever switches it off has thereby taken back at once what a job then deletes.
alter table conversation_members
    add column if not exists seen_seq bigint not null default 0,
    add column if not exists seen_of jsonb not null default '{}',
    add column if not exists seen_resets integer not null default 0;

-- +goose Down
alter table conversation_members
    drop column if exists seen_resets,
    drop column if exists seen_of,
    drop column if exists seen_seq;
alter table spaces
    drop column if exists seen_resets,
    drop column if exists show_seen;
alter table accounts
    drop column if exists seen_resets,
    drop column if exists show_seen;
