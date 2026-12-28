-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00018. The migration changes memberships and then accounts, and a request of
-- the previous release can hold accounts while it waits for memberships (a new name of an account): in one transaction
-- the migration would wait for that request while holding what it waits for, and PostgreSQL would abort one of the two.
-- Every statement can therefore run again: a pod that dies halfway leaves no version behind, and the next one starts
-- from the top.

-- +goose Up

-- What a member says about themselves on their profile card (specification 3.3): what they do and how to reach them by
-- phone. Both belong to the membership, like its display name, and go when it ends; an empty one is not set.
alter table memberships
    add column if not exists title text not null default '',
    add column if not exists phone text not null default '';

-- No row has either yet: `not valid` spares the scan of the table, and every row written from now on is checked.
alter table memberships
    drop constraint if exists memberships_title_phone_check,
    add constraint memberships_title_phone_check
        check (char_length(title) <= 100 and char_length(phone) <= 40) not valid;

-- Whether others see the local time of the account (specification 3.1). While it is off, no query hands its time zone to
-- anybody else.
alter table accounts
    add column if not exists show_local_time boolean not null default true;

-- +goose Down
alter table accounts
    drop column if exists show_local_time;

alter table memberships
    drop column if exists title,
    drop column if exists phone;
