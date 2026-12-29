-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00018: a request that holds one of the two tables and waits for the other must
-- not wait for the migration as well. Every statement can therefore run again.

-- +goose Up

-- Which languages there are is known to the server alone from now on (internal/locale, specification 3.16): it checks what
-- it writes, and a further language takes no migration. What another release has written, a pod reads as "auto".
-- spaces.search_language keeps its check: it names the dictionaries of nacho_search_config (00006), which every message is
-- indexed with.
alter table accounts
    drop constraint if exists accounts_locale_check;

alter table email_links
    drop constraint if exists email_links_locale_check;

-- +goose Down
alter table accounts
    drop constraint if exists accounts_locale_check,
    add constraint accounts_locale_check check (locale in ('auto', 'de', 'en')) not valid;

update accounts set locale = 'auto' where locale not in ('auto', 'de', 'en');

alter table email_links
    drop constraint if exists email_links_locale_check,
    add constraint email_links_locale_check check (locale in ('de', 'en')) not valid;

update email_links set locale = 'en' where locale not in ('de', 'en');
