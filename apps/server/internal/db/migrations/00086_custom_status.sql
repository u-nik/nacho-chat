-- +goose Up

-- The status a member gives themselves in a Space (specification 3.13): an emoji, a text and an end. It belongs to the
-- membership, like its colors: leaving the Space takes it away, deactivating keeps it. One function reads it
-- (internal/customstatus). A status is set while custom_status_emoji is not empty; without an emoji of the member's
-- choice it holds the one that is shown then.
--
-- An emoji of the Space is named by custom_status_emoji_id and takes the place of the other while the Space has it. It
-- has no foreign key: emoji_cleanup deletes a removed emoji without a look at the members, and an ID with no emoji
-- behind it shows the other one.
--
-- custom_status_job is the job that ends the status at custom_status_until; another one with the same member does
-- nothing.
alter table memberships
    add column custom_status_emoji    text not null default '',
    add column custom_status_emoji_id uuid,
    add column custom_status_text     text not null default '',
    add column custom_status_until    timestamptz,
    add column custom_status_job      bigint;

-- No row has a status yet: `not valid` spares the scan of the table, and every row written from now on is checked.
alter table memberships add constraint memberships_custom_status_check
    check (char_length(custom_status_text) <= 100
        and (custom_status_emoji <> ''
            or (custom_status_emoji_id is null and custom_status_text = '' and custom_status_until is null))) not valid;

-- +goose Down
alter table memberships
    drop column custom_status_emoji,
    drop column custom_status_emoji_id,
    drop column custom_status_text,
    drop column custom_status_until,
    drop column custom_status_job;
