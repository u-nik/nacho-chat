-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction. Every statement can run again: an attempt that gives up
-- starts over here.

-- +goose Up

-- The list of all files of a conversation (specification 3.33) reads them newest first, a page at a time. message_id is
-- the time: it is a UUID that starts with when the message came into the conversation (a copy from another Space with when
-- it was copied), and a file has none until then. Only what the list shows is in the index: files that are cleared, not
-- deleted and on a message.
--
-- Built without locking the table, so uploads go on meanwhile. A build that breaks off leaves an invalid index behind,
-- which goes first.
-- +goose StatementBegin
do $$
begin
    if exists (select from pg_index
               where indexrelid = to_regclass('files_conversation_sent_idx') and not indisvalid) then
        drop index files_conversation_sent_idx;
    end if;
end $$;
-- +goose StatementEnd

-- The build waits for every transaction that is older than itself: twenty times as long as the migration waits for a
-- lock otherwise, a minute by default and where the connection comes without a limit, and not for good. Among them can
-- be a pod of the previous release that starts right now and waits for the migration lock, which this pod holds: only
-- when this one gives up and starts over does either get on.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create index concurrently if not exists files_conversation_sent_idx
    on files (space_id, conversation_id, message_id desc, position)
    where message_id is not null and status = 'released' and deleted_at is null;
reset lock_timeout;

-- +goose Down
drop index if exists files_conversation_sent_idx;
