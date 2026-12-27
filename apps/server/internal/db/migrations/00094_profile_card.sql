-- +goose Up

-- What a member says about themselves on their profile card (specification 3.3): what they do and how to reach them by
-- phone. Both belong to the membership, like its display name, and go when it ends; an empty one is not set.
alter table memberships
    add column title text not null default '',
    add column phone text not null default '';

-- No row has either yet: `not valid` spares the scan of the table, and every row written from now on is checked.
alter table memberships add constraint memberships_title_phone_check
    check (char_length(title) <= 100 and char_length(phone) <= 40) not valid;

-- Whether others see the local time of the account (specification 3.1). While it is off, no query hands its time zone to
-- anybody else.
alter table accounts
    add column show_local_time boolean not null default true;

-- +goose Down
alter table accounts
    drop column show_local_time;

alter table memberships
    drop column title,
    drop column phone;
