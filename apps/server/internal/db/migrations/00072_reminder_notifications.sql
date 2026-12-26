-- +goose NO TRANSACTION
-- An index is built concurrently only outside a transaction, so each statement commits on its own. Every statement can
-- therefore run again: an attempt that gives up starts over from the top.

-- +goose Up

-- The reminder of a saved message (specification 3.14, 3.31) stands beside what the member was notified about when the
-- message came, and applies whether or not they have read it: a kind of its own, and reminder in the key. A pod of the
-- previous release writes no such row; it leaves the column at its default.
alter table notifications add column if not exists reminder boolean not null default false;

-- Every row there is satisfies the wider check: `not valid` spares the scan under the lock, and every row written from
-- now on is checked.
alter table notifications
    drop constraint if exists notifications_kind_check,
    add constraint notifications_kind_check check (kind in ('direct', 'mention', 'thread', 'message', 'reminder')) not valid;

-- The wider key is built without locking the table and then takes the place of the old one at once. A build that breaks
-- off leaves an invalid index behind: it goes first.
-- +goose StatementBegin
do $$
begin
    if exists (select 1 from pg_index where indexrelid = to_regclass('notifications_reminder_key') and not indisvalid) then
        drop index notifications_reminder_key;
    end if;
end $$;
-- +goose StatementEnd

-- A build waits for every transaction that is older than itself, as in 00066.
select set_config('lock_timeout', (coalesce(nullif(extract(epoch from current_setting('lock_timeout')::interval), 0), 3) * 20000)::bigint::text, false);
create unique index concurrently if not exists notifications_reminder_key on notifications (space_id, member_id, message_id, reminder);
reset lock_timeout;

-- An attempt that got as far as this before has the wider key already, and built the index once more for nothing.
-- +goose StatementBegin
do $$
begin
    if exists (select 1 from pg_index i
               join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
               where i.indrelid = 'notifications'::regclass and i.indisprimary and a.attname = 'reminder') then
        drop index notifications_reminder_key;
    else
        alter table notifications
            drop constraint notifications_pkey,
            add constraint notifications_pkey primary key using index notifications_reminder_key;
    end if;
end $$;
-- +goose StatementEnd

-- A reminder counts although the member has read the message or muted the conversation, until its entry changes or goes.
-- Its kind comes from its place: a pod of the previous release that takes back a mention after an edit writes another kind
-- into every row of the message. The columns and privileges of the view stay: such pods read it unchanged.
create or replace view own_notifications with (security_barrier = true, security_invoker = false) as
    select n.space_id, n.member_id, n.conversation_id, n.message_id,
           (case when n.reminder then 'reminder' else n.kind end)::text as kind, n.created_at
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    join notifications n on n.space_id = m.space_id and n.member_id = m.id
    join messages msg on msg.space_id = n.space_id and msg.id = n.message_id and msg.deleted_at is null
    join conversations c on c.space_id = n.space_id and c.id = n.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = n.space_id and cm.conversation_id = n.conversation_id and cm.member_id = n.member_id
    left join thread_subscriptions ts
      on ts.space_id = n.space_id and ts.root_id = n.thread_root_id and ts.member_id = n.member_id
    where m.account_id = nacho_account()
      and m.status = 'active'
      and (n.reminder
           or (cm.notification_level is distinct from 'muted'
               and case when n.thread_root_id is null then n.seq > cm.last_read_seq
                        when ts.root_id is not null then n.seq > ts.last_read_seq
                        else n.not_following end));

-- As before, by the wider key.
-- +goose StatementBegin
create or replace function nacho_remove_old_notifications(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with old as (
            select space_id, member_id, message_id, reminder
            from notifications
            where created_at < created_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from notifications n
            using old
            where n.space_id = old.space_id and n.member_id = old.member_id and n.message_id = old.message_id
              and n.reminder = old.reminder
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

-- +goose Down
-- Repeatable like the way up: the last statement drops the column, so an attempt that starts over adds it again first.
alter table notifications add column if not exists reminder boolean not null default false;
delete from notifications where reminder;
-- +goose StatementBegin
create or replace function nacho_remove_old_notifications(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with old as (
            select space_id, member_id, message_id
            from notifications
            where created_at < created_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from notifications n
            using old
            where n.space_id = old.space_id and n.member_id = old.member_id and n.message_id = old.message_id
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd
create or replace view own_notifications with (security_barrier = true, security_invoker = false) as
    select n.space_id, n.member_id, n.conversation_id, n.message_id, n.kind, n.created_at
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    join notifications n on n.space_id = m.space_id and n.member_id = m.id
    join messages msg on msg.space_id = n.space_id and msg.id = n.message_id and msg.deleted_at is null
    join conversations c on c.space_id = n.space_id and c.id = n.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = n.space_id and cm.conversation_id = n.conversation_id and cm.member_id = n.member_id
    left join thread_subscriptions ts
      on ts.space_id = n.space_id and ts.root_id = n.thread_root_id and ts.member_id = n.member_id
    where m.account_id = nacho_account()
      and m.status = 'active'
      and cm.notification_level is distinct from 'muted'
      and case when n.thread_root_id is null then n.seq > cm.last_read_seq
               when ts.root_id is not null then n.seq > ts.last_read_seq
               else n.not_following end;
alter table notifications
    drop constraint if exists notifications_kind_check,
    add constraint notifications_kind_check check (kind in ('direct', 'mention', 'thread', 'message')) not valid;
alter table notifications
    drop constraint notifications_pkey,
    add constraint notifications_pkey primary key (space_id, member_id, message_id);
alter table notifications drop column reminder;
