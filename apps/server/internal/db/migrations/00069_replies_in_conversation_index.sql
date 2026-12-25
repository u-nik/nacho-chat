-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction. The build is a migration of its own, so an attempt that
-- gives up starts over here and does not lock messages again (00068). Every statement can run again.

-- +goose Up

-- The places of replies in the history of their conversation (00068): the history reads them in their order, and no two
-- share a number. Hardly a message has one, but the build reads all of them: concurrently, so that requests go on
-- meanwhile. A build that breaks off leaves an invalid index behind, which goes first.
-- +goose StatementBegin
do $$
begin
    if exists (select from pg_index
               where indexrelid = to_regclass('messages_conversation_seq_key') and not indisvalid) then
        drop index messages_conversation_seq_key;
    end if;
end $$;
-- +goose StatementEnd

-- The build waits for every transaction that is older than itself: twenty times as long as the migration waits for a
-- lock otherwise, a minute by default and where the connection comes without a limit, and not for good. Among them can
-- be a pod of the previous release that starts right now and waits for the migration lock, which this pod holds: only
-- when this one gives up and starts over does either get on.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create unique index concurrently if not exists messages_conversation_seq_key
    on messages (space_id, conversation_id, conversation_seq) where conversation_seq is not null;
reset lock_timeout;

-- +goose Down
drop index if exists messages_conversation_seq_key;
