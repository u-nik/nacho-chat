-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction. The builds are a migration of their own, so an attempt that
-- gives up starts over here (00066). Every statement can run again.

-- +goose Up

-- What retention looks for in a conversation (specification 5.9): the messages that are due, the oldest first, and the
-- placeholders it has left. The first one also answers how many a period would delete.
-- Built without locking the table; an invalid index that an earlier build left behind goes first.
-- +goose StatementBegin
do $$
declare
    broken regclass;
begin
    for broken in
        select indexrelid::regclass from pg_index
        where not indisvalid
          and indexrelid in (to_regclass('messages_said_idx'), to_regclass('messages_expired_idx'))
    loop
        execute format('drop index %s', broken);
    end loop;
end $$;
-- +goose StatementEnd

-- A build waits for every transaction that is older than itself, as in 00066.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create index concurrently if not exists messages_said_idx
    on messages (space_id, conversation_id, created_at, id) where expired_at is null;
create index concurrently if not exists messages_expired_idx
    on messages (space_id, conversation_id, id) where expired_at is not null;
reset lock_timeout;

-- +goose Down
drop index if exists messages_expired_idx;
drop index if exists messages_said_idx;
