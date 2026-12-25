-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction. The builds are a migration of their own, so an attempt that
-- gives up starts over here and does not lock spaces and messages again (00065). Every statement can run again.

-- +goose Up

-- Foreign keys without an index that serves them: with every message, conversation and member that goes, the database
-- looks for the rows that refer to it, and without one it reads all rows of the Space each time. The existing indexes of
-- files leave out the deleted ones, which refer to their message and their conversation as well.
--
-- Built without locking the tables, so requests go on meanwhile. A build that breaks off leaves an invalid index behind:
-- it goes first, and one that an earlier run finished stays.
-- +goose StatementBegin
do $$
declare
    broken regclass;
begin
    for broken in
        select indexrelid::regclass from pg_index
        where not indisvalid and indexrelid in (
            to_regclass('files_message_reference_idx'), to_regclass('files_conversation_reference_idx'),
            to_regclass('scheduled_messages_thread_root_idx'), to_regclass('reactions_member_idx'))
    loop
        execute format('drop index %s', broken);
    end loop;
end $$;
-- +goose StatementEnd

-- A build waits for every transaction that is older than itself: twenty times as long as the migration waits for a lock
-- otherwise, a minute by default and where the connection comes without a limit, and not for good. Among them can be a
-- pod of the previous release that starts right now and waits for the migration lock, which this pod holds: only when
-- this one gives up and starts over does either get on.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create index concurrently if not exists files_message_reference_idx on files (space_id, message_id) where message_id is not null;
create index concurrently if not exists files_conversation_reference_idx on files (space_id, conversation_id) where conversation_id is not null;
create index concurrently if not exists scheduled_messages_thread_root_idx on scheduled_messages (space_id, thread_root_id) where thread_root_id is not null;
create index concurrently if not exists reactions_member_idx on reactions (space_id, member_id);
reset lock_timeout;

-- +goose Down
drop index if exists reactions_member_idx;
drop index if exists scheduled_messages_thread_root_idx;
drop index if exists files_conversation_reference_idx;
drop index if exists files_message_reference_idx;
