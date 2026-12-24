-- +goose NO TRANSACTION
-- Each statement commits on its own: an index is built concurrently only outside a transaction, and the migration never
-- holds spaces and messages at once, which requests take in either order. Every statement can therefore run again: a pod
-- that dies halfway leaves no version behind, and the next one starts from the top.

-- +goose Up

-- When worker began to remove a deleted Space for good (specification 3.2, 5.9). It removes the messages in batches, each
-- in a transaction of its own; from the first one on nobody restores the Space any more.
alter table spaces add column if not exists purge_started_at timestamptz;

-- Also for a pod of the previous release, which does not look at the column when it restores a Space.
-- +goose StatementBegin
alter table spaces drop constraint if exists spaces_purge_started_check;
alter table spaces add constraint spaces_purge_started_check check (purge_started_at is null or deleted_at is not null);
-- +goose StatementEnd

-- Spaces whose restore period has expired, in the order of their ID and page by page: one that cannot be removed does not
-- hide those behind it. Pods of the previous release call the function without a page; the next release drops that one.
-- +goose StatementBegin
create or replace function nacho_spaces_due_for_purge(after_id uuid, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select id from spaces where purge_at <= now() and id > after_id order by id limit max_rows $$;
revoke all on function nacho_spaces_due_for_purge(uuid, integer) from public;
grant execute on function nacho_spaces_due_for_purge(uuid, integer) to nacho_app;
-- +goose StatementEnd

-- For how many seconds the deleted Space that has waited longest has been due for removal, 0 without one: the alert on an
-- overdue removal goes by it (specification 4.4). It names no Space.
-- +goose StatementBegin
create or replace function nacho_space_purge_delay() returns double precision
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select coalesce(extract(epoch from now() - min(purge_at)), 0)::double precision from spaces where purge_at <= now() $$;
revoke all on function nacho_space_purge_delay() from public;
grant execute on function nacho_space_purge_delay() to nacho_app;
-- +goose StatementEnd

-- Until now messages only went with their channel or their Space. A single one can be removed where either is being
-- removed for good, and nowhere else.
-- +goose StatementBegin
drop policy if exists messages_delete on messages;
create policy messages_delete on messages for delete
    using (space_id = nacho_space()
        and ((select s.purge_started_at is not null from spaces s where s.id = nacho_space())
            or exists (select 1 from conversations c
                       where c.space_id = messages.space_id and c.id = messages.conversation_id
                         and c.deleted_at is not null)));
grant delete on messages to nacho_app;
-- +goose StatementEnd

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
-- otherwise (a minute by default), and not for good. Among them can be a pod of the previous release that starts right
-- now and waits for the migration lock, which this pod holds: only when this one gives up and starts over does either
-- get on.
select set_config('lock_timeout', (extract(epoch from current_setting('lock_timeout')::interval) * 20000)::bigint::text, false);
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
drop policy messages_delete on messages;
revoke delete on messages from nacho_app;
drop function nacho_space_purge_delay();
drop function nacho_spaces_due_for_purge(uuid, integer);
alter table spaces drop constraint spaces_purge_started_check;
alter table spaces drop column purge_started_at;
