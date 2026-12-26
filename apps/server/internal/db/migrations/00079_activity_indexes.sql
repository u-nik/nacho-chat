-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction. The builds are a migration of their own, so an attempt that
-- gives up starts over here and does not lock reactions and memberships again (00078). Every statement can run again.

-- +goose Up

-- What the activity of a member reads (specification 3.14): who reacted to their messages, and what they were notified
-- about, each by time. The first one holds all the question needs, so that it need not touch the rows; at this point no
-- reaction names the author of its message, and the build only reads the table (twice, as every concurrent one).
-- Built without locking the tables; an invalid index that an earlier build left behind goes first.
-- +goose StatementBegin
do $$
declare
    broken regclass;
begin
    for broken in
        select indexrelid::regclass from pg_index
        where not indisvalid
          and indexrelid in (to_regclass('reactions_message_author_idx'), to_regclass('notifications_member_idx'))
    loop
        execute format('drop index %s', broken);
    end loop;
end $$;
-- +goose StatementEnd

-- A build waits for every transaction that is older than itself, as in 00066.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create index concurrently if not exists reactions_message_author_idx
    on reactions (space_id, message_author_id, created_at) include (message_id, member_id) where message_author_id is not null;
create index concurrently if not exists notifications_member_idx on notifications (space_id, member_id, created_at, message_id);
reset lock_timeout;

-- +goose Down
drop index if exists notifications_member_idx;
drop index if exists reactions_message_author_idx;
