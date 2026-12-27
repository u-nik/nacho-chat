-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction, in a migration of its own, as in 00069. Every statement
-- can run again.

-- +goose Up

-- The entries of the search index that do not know about links yet (00087), for the job that adds it. At first that is
-- every entry there is, so the build reads all of them: concurrently, so that messages are sent meanwhile. Afterwards
-- the index is empty. A build that breaks off leaves an invalid index behind, which goes first.
-- +goose StatementBegin
do $$
begin
    if exists (select from pg_index
               where indexrelid = to_regclass('message_search_without_links_idx') and not indisvalid) then
        drop index message_search_without_links_idx;
    end if;
end $$;
-- +goose StatementEnd

-- The build waits for every transaction that is older than itself, and not for good: the reasons are in 00069.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create index concurrently if not exists message_search_without_links_idx
    on message_search (space_id, message_id) where has_link is null;
reset lock_timeout;

-- +goose Down
drop index if exists message_search_without_links_idx;
