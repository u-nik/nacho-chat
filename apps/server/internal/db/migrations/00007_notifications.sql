-- +goose Up

-- How loud a conversation is for a member (specification 3.14): everything, mentions only, muted. Empty
-- means the default: everything in direct messages, mentions only in channels.
alter table conversation_members
    add column notification_level text check (notification_level in ('all', 'mentions', 'muted'));

-- Through which delivery channels an account wants to be notified: in the browser, by Web Push, by email.
alter table accounts
    add column notify_browser boolean not null default true,
    add column notify_push    boolean not null default true,
    add column notify_email   boolean not null default true;

-- What a member was notified about: at most one row per member and message, with the reason.
-- seq and thread_root_id say what "read" is measured against: the read state of the conversation or that of
-- the thread. mail_pending: the row still belongs in an email, because the member was at no browser at that
-- moment and wants emails; the email about unread messages clears the flag again. mail_claim: the job that
-- writes the email and has reserved the row for it, mail_claimed_at: when it last did. A job only reads what
-- it has reserved, and only that counts as told afterwards; a second job for the same member only gets the
-- row once the first has not touched it for a long time.
-- The rows are transient: they go with the message and are removed after 30 days.
create table notifications (
    space_id        uuid        not null references spaces (id) on delete cascade,
    member_id       uuid        not null,
    message_id      uuid        not null,
    conversation_id uuid        not null,
    kind            text        not null check (kind in ('direct', 'mention', 'thread', 'message')),
    thread_root_id  uuid,
    seq             bigint      not null,
    mail_pending    boolean     not null default false,
    mail_claim      bigint,
    mail_claimed_at timestamptz,
    created_at      timestamptz not null default now(),
    primary key (space_id, member_id, message_id),
    foreign key (space_id, member_id) references memberships (space_id, id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade
);

create index notifications_message_idx on notifications (space_id, message_id);
create index notifications_conversation_idx on notifications (space_id, conversation_id);
create index notifications_created_at_idx on notifications (created_at);

alter table notifications enable row level security;

create policy notifications_select on notifications for select
    using (space_id = nacho_space());
create policy notifications_insert on notifications for insert
    with check (space_id = nacho_space());
create policy notifications_update on notifications for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy notifications_delete on notifications for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on notifications to nacho_app;

-- Where Web Push goes: the address that the push service of a browser has assigned to it. It belongs to the
-- session of this browser, at most one per session, and ends with it: whoever has signed out gets nothing
-- more. The server sends no payload; it therefore does not store the browser's keys for one
-- (specification 3.14).
create table push_subscriptions (
    session_id uuid primary key references sessions (id) on delete cascade,
    account_id uuid        not null references accounts (id) on delete cascade,
    endpoint   text        not null unique,
    created_at timestamptz not null default now()
);

create index push_subscriptions_account_idx on push_subscriptions (account_id);

grant select, insert, update, delete on push_subscriptions to nacho_app;

-- A muted conversation no longer counts toward the unread count of the Space; mentions there still count.
-- muted says that the row is a muted conversation: a client that updates the counters of a Space without
-- knowing its conversations learns this way that it cannot do that there.
create or replace view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread,
           coalesce(mine.mentions, 0)::bigint as mentions, coalesce(mine.muted, false) as muted
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    left join (
        select cm.space_id, cm.member_id, c.id as conversation_id,
               case when cm.notification_level = 'muted' then 0
                    else greatest(c.last_seq - cm.last_read_seq, 0) end as unread,
               cm.notification_level is not distinct from 'muted' as muted,
               (select count(distinct x.message_id)
                from mentions x
                where x.space_id = cm.space_id
                  and x.conversation_id = cm.conversation_id
                  and x.thread_root_id is null
                  and x.seq > cm.last_read_seq
                  and x.author_id <> cm.member_id
                  and (x.member_id = cm.member_id or x.member_id is null)) as mentions
        from conversation_members cm
        join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
    ) mine on mine.space_id = m.space_id and mine.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active';

-- Across all Spaces: what the account of the transaction was notified about and which of it it has not read
-- yet. The service worker of a browser asks for this when a push wakes it. Like own_conversations, the view
-- reads with the privileges of its owner, only shows rows of the account of the transaction and only returns
-- IDs. A notification only counts while the message exists, the member belongs to the conversation, has not
-- muted it and, for a reply, follows the thread.
create view own_notifications with (security_barrier = true, security_invoker = false) as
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
               else ts.root_id is not null and n.seq > ts.last_read_seq end;

grant select on own_notifications to nacho_app;

-- Removes notifications older than created_before across all Spaces, at most max_rows per call, and returns
-- how many there were. The function locks no Space; it skips rows that someone holds.
-- +goose StatementBegin
create function nacho_remove_old_notifications(created_before timestamptz, max_rows integer) returns integer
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

revoke all on function nacho_remove_old_notifications(timestamptz, integer) from public;
grant execute on function nacho_remove_old_notifications(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_remove_old_notifications(timestamptz, integer);
drop view own_notifications;
-- A view does not lose a column with `create or replace`: it is created anew.
drop view own_conversations;
create view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread,
           coalesce(mine.mentions, 0)::bigint as mentions
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    left join (
        select cm.space_id, cm.member_id, c.id as conversation_id,
               greatest(c.last_seq - cm.last_read_seq, 0) as unread,
               (select count(distinct x.message_id)
                from mentions x
                where x.space_id = cm.space_id
                  and x.conversation_id = cm.conversation_id
                  and x.thread_root_id is null
                  and x.seq > cm.last_read_seq
                  and x.author_id <> cm.member_id
                  and (x.member_id = cm.member_id or x.member_id is null)) as mentions
        from conversation_members cm
        join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
    ) mine on mine.space_id = m.space_id and mine.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active';
grant select on own_conversations to nacho_app;
drop table push_subscriptions;
drop table notifications;
alter table accounts
    drop column notify_email,
    drop column notify_push,
    drop column notify_browser;
alter table conversation_members drop column notification_level;
