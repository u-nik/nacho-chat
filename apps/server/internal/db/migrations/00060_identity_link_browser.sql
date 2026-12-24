-- +goose Up

-- The link of a sign-in through a provider no longer links by itself (specification 5.3, #194): it keeps the hash of a
-- cookie of the browser that began the sign-in, and what the provider calls the identity, for the page of the link.
-- Expand: both stay empty in a link of a release before, which then counts as opened in another browser. A pod of that
-- release that replaces a link gives it a new ID and leaves these columns as they were: details_of is the ID of the
-- link they were written for, and they count for no other.
alter table email_links
    add column browser_hash bytea check (octet_length(browser_hash) = 32),
    add column identity     text check (length(identity) between 1 and 255),
    add column details_of   uuid;

-- +goose Down
alter table email_links drop column details_of, drop column identity, drop column browser_hash;
