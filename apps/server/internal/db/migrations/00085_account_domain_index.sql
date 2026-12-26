-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction. Every statement can run again (00066).

-- +goose Up

-- The accounts of a domain: when a Space proves one or loses it, their browsers hear that the Spaces they are offered
-- have changed (specification 3.34), while the Space is locked.
--
-- Built without locking the table, so sign-ins go on meanwhile. A build that breaks off leaves an invalid index behind:
-- it goes first, and one that an earlier run finished stays.
-- +goose StatementBegin
do $$
begin
    if exists (select 1 from pg_index where not indisvalid and indexrelid = to_regclass('accounts_domain_idx')) then
        drop index accounts_domain_idx;
    end if;
end $$;
-- +goose StatementEnd

-- A build waits for every transaction that is older than itself: twenty times as long as the migration waits for a lock
-- otherwise, a minute by default and where the connection comes without a limit, and not for good (00066).
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create index concurrently if not exists accounts_domain_idx on accounts (nacho_address_domain(email), id)
    where deleted_at is null and email <> '';
reset lock_timeout;

-- +goose Down
drop index if exists accounts_domain_idx;
