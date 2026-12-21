-- +goose Up

-- The built-in sign-in, phase 4 (specification 5.3, #155): identity providers over OpenID Connect.

-- A link that links an identity of a provider to an account names the identity: an account that exists links it once
-- its address opened the link; an address without an account gets one, linked to the identity, and the name the
-- provider gave. Such a link has no account yet, as one for registering, and a new one for the same address replaces
-- the one before. Expand: pods of the previous release write no link_identity and leave the new columns empty.
alter table email_links
    add column provider text check (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
    add column subject  text check (length(subject) between 1 and 255),
    add column name     text check (length(name) <= 320);

alter table email_links drop constraint email_links_check;
alter table email_links
    add constraint email_links_account_check check (
        case purpose
            when 'register' then account_id is null
            when 'link_identity' then true
            else account_id is not null
        end),
    add constraint email_links_identity_check check ((purpose = 'link_identity') = (provider is not null and subject is not null));

create unique index email_links_identity_key on email_links (lower(email)) where purpose = 'link_identity' and account_id is null;

-- +goose Down
drop index email_links_identity_key;
alter table email_links drop constraint email_links_identity_check;
alter table email_links drop constraint email_links_account_check;
delete from email_links where purpose = 'link_identity' and account_id is null;
alter table email_links add constraint email_links_check check ((purpose = 'register') = (account_id is null));
alter table email_links drop column name, drop column subject, drop column provider;
