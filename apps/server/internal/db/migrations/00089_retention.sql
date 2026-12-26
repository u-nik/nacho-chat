-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00065: the migration never holds spaces, conversations and messages at once.
-- Every statement can run again.

-- +goose Up

-- After how many days a Space deletes the messages of its channels, and those of its direct messages (specification
-- 3.35); null keeps them forever. Until *_from the period before the change applies (*_before_days); without *_from, or
-- behind it, the new one. *_from stays once it has passed: nothing was due before it.
alter table spaces
    add column if not exists channel_retention_days        integer,
    add column if not exists channel_retention_before_days integer,
    add column if not exists channel_retention_from        timestamptz,
    add column if not exists direct_retention_days         integer,
    add column if not exists direct_retention_before_days  integer,
    add column if not exists direct_retention_from         timestamptz;

-- The period of a channel of its own: retention_own says that it has one, which may be forever. A change waits as in
-- spaces, also the return to the period of the Space (retention_own is false again and retention_from ahead). Until it
-- applies, the channel keeps the period it had (retention_before_days), whatever the Space sets meanwhile;
-- retention_before_own says whether that was its own, which is what taking the change back restores.
-- expired_seq is the place in the history up to which retention has removed everything but placeholders: nothing up to
-- it is unread. expired_before is the latest moment up to which it has removed messages: nothing said before it comes
-- back with a shared channel.
alter table conversations
    add column if not exists retention_own         boolean not null default false,
    add column if not exists retention_days        integer,
    add column if not exists retention_before_own  boolean not null default false,
    add column if not exists retention_before_days integer,
    add column if not exists retention_from        timestamptz,
    add column if not exists expired_seq           bigint  not null default 0,
    add column if not exists expired_before        timestamptz;

-- expired_at is when retention has erased a message that stays as a placeholder, because its thread goes on.
-- expired_reply_seq is, on the message a thread begins with, the number up to which its replies are gone.
alter table messages
    add column if not exists expired_at        timestamptz,
    add column if not exists expired_reply_seq bigint not null default 0;

-- The original went by retention: the other Space of a shared channel keeps what its copy says.
alter table message_forwards add column if not exists expired boolean not null default false;

-- +goose StatementBegin
alter table spaces drop constraint if exists spaces_retention_check;
alter table spaces add constraint spaces_retention_check check (
    channel_retention_days between 1 and 3650 and channel_retention_before_days between 1 and 3650
    and direct_retention_days between 1 and 3650 and direct_retention_before_days between 1 and 3650);
-- +goose StatementEnd
-- +goose StatementBegin
alter table conversations drop constraint if exists conversations_retention_check;
alter table conversations add constraint conversations_retention_check check (
    retention_days between 1 and 3650 and retention_before_days between 1 and 3650
    and (retention_own or retention_days is null)
    and (kind in ('public', 'private') or (not retention_own and retention_from is null)));
-- +goose StatementEnd

-- The period in effect now, of every conversation that is not deleted: days is null for forever, since is when it came
-- into effect, null if that does not matter (nothing was due before). Whatever asks which messages are due reads it
-- here. A day has 24 hours, whatever the time zone of the session.
-- +goose StatementBegin
create or replace view conversation_periods with (security_invoker = true) as
    select c.space_id, c.id as conversation_id,
           case when c.retention_from > now() then c.retention_before_days
                when c.retention_own then c.retention_days
                when c.kind in ('public', 'private') then
                    case when s.channel_retention_from > now() then s.channel_retention_before_days else s.channel_retention_days end
                else case when s.direct_retention_from > now() then s.direct_retention_before_days else s.direct_retention_days end
           end as days,
           case when c.retention_from > now() then null
                when c.retention_own then c.retention_from
                when c.kind in ('public', 'private') then
                    greatest(c.retention_from, case when s.channel_retention_from <= now() then s.channel_retention_from end)
                else case when s.direct_retention_from <= now() then s.direct_retention_from end
           end as since
    from conversations c
    join spaces s on s.id = c.space_id
    where c.deleted_at is null;
grant select on conversation_periods to nacho_app;
-- +goose StatementEnd

-- As in 00065, and a message whose period is over, or that retention has made a placeholder.
-- +goose StatementBegin
drop policy if exists messages_delete on messages;
create policy messages_delete on messages for delete
    using (space_id = nacho_space()
        and (expired_at is not null
            or (select s.purge_started_at is not null from spaces s where s.id = nacho_space())
            or exists (select 1 from conversations c
                       where c.space_id = messages.space_id and c.id = messages.conversation_id
                         and c.deleted_at is not null)
            or exists (select 1 from conversation_periods p
                       where p.space_id = messages.space_id and p.conversation_id = messages.conversation_id
                         and messages.created_at <= now() - p.days * interval '24 hours')));
-- +goose StatementEnd

-- The record of a call goes with its entry (3.29), also where that stays as a placeholder: who was in it goes with the
-- call, by the key. Only that of a call that is over, and whose entry has had its time.
-- +goose StatementBegin
drop policy if exists calls_delete on calls;
create policy calls_delete on calls for delete
    using (space_id = nacho_space()
        and ended_at is not null
        and exists (select 1
                    from messages m
                    join conversation_periods p on p.space_id = m.space_id and p.conversation_id = m.conversation_id
                    where m.space_id = calls.space_id and m.id = calls.message_id
                      and m.created_at <= now() - p.days * interval '24 hours'));
grant delete on calls to nacho_app;
-- +goose StatementEnd

-- Whether anything of a Space is due: a message whose period is over, or a placeholder no reply needs any more. A Space
-- that is deleted and can be restored is among them.
-- +goose StatementBegin
create or replace function nacho_spaces_with_expired_messages(after_id uuid, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select s.id
        from spaces s
        where s.id > after_id
          and s.purge_started_at is null
          and (exists (select 1
                       from conversation_periods p
                       where p.space_id = s.id
                         and p.days is not null
                         and exists (select 1
                                     from messages m
                                     where m.space_id = p.space_id
                                       and m.conversation_id = p.conversation_id
                                       and m.expired_at is null
                                       and m.created_at <= now() - p.days * interval '24 hours'))
               or exists (select 1
                          from messages m
                          where m.space_id = s.id
                            and m.expired_at is not null
                            and not exists (select 1 from messages r where r.space_id = m.space_id and r.thread_root_id = m.id)
                            and not exists (select 1 from scheduled_messages w where w.space_id = m.space_id and w.thread_root_id = m.id)))
        order by s.id
        limit max_rows
    $$;
revoke all on function nacho_spaces_with_expired_messages(uuid, integer) from public;
grant execute on function nacho_spaces_with_expired_messages(uuid, integer) to nacho_app;
-- +goose StatementEnd

-- For how many seconds the message that has waited longest should have been gone, 0 without one: since its period was
-- over, or since that period came into effect. The alert on retention that falls behind goes by it (specification 4.4).
-- It names no Space. The entry of a call that still runs is not waiting.
-- +goose StatementBegin
create or replace function nacho_retention_delay() returns double precision
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select coalesce(max(extract(epoch from now() - greatest(oldest.created_at + p.days * interval '24 hours', p.since))), 0)::double precision
        from conversation_periods p
        join spaces s on s.id = p.space_id and s.purge_started_at is null
        cross join lateral (
            select m.created_at
            from messages m
            where m.space_id = p.space_id
              and m.conversation_id = p.conversation_id
              and m.expired_at is null
              and not exists (select 1 from calls c where c.space_id = m.space_id and c.message_id = m.id and c.ended_at is null)
            order by m.created_at, m.id
            limit 1) oldest
        where p.days is not null
          and oldest.created_at <= now() - p.days * interval '24 hours'
    $$;
revoke all on function nacho_retention_delay() from public;
grant execute on function nacho_retention_delay() to nacho_app;
-- +goose StatementEnd

-- As in 00007, and what retention has removed is not unread.
-- +goose StatementBegin
create or replace view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread,
           coalesce(mine.mentions, 0)::bigint as mentions, coalesce(mine.muted, false) as muted
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    left join (
        select cm.space_id, cm.member_id, c.id as conversation_id,
               case when cm.notification_level = 'muted' then 0
                    else greatest(c.last_seq - greatest(cm.last_read_seq, c.expired_seq), 0) end as unread,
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
-- +goose StatementEnd

-- As in 00009, and replies that retention has removed are not unread: their thread stays while a reply is scheduled.
-- +goose StatementBegin
create or replace view own_threads with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, count(*)::bigint as unread
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    join thread_subscriptions ts on ts.space_id = m.space_id and ts.member_id = m.id
    join messages r on r.space_id = ts.space_id and r.id = ts.root_id
                   and r.last_reply_seq > greatest(ts.last_read_seq, r.expired_reply_seq)
    join conversations c on c.space_id = r.space_id and c.id = r.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active'
      and cm.notification_level is distinct from 'muted'
    group by m.space_id, m.id;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
create or replace view own_threads with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, count(*)::bigint as unread
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null
    join thread_subscriptions ts on ts.space_id = m.space_id and ts.member_id = m.id
    join messages r on r.space_id = ts.space_id and r.id = ts.root_id and r.last_reply_seq > ts.last_read_seq
    join conversations c on c.space_id = r.space_id and c.id = r.conversation_id and c.deleted_at is null
    join conversation_members cm
      on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = m.id
    where m.account_id = nacho_account()
      and m.status = 'active'
      and cm.notification_level is distinct from 'muted'
    group by m.space_id, m.id;
-- +goose StatementEnd
-- +goose StatementBegin
revoke delete on calls from nacho_app;
drop policy if exists calls_delete on calls;
-- +goose StatementEnd
-- +goose StatementBegin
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
-- +goose StatementEnd
drop function if exists nacho_retention_delay();
drop function if exists nacho_spaces_with_expired_messages(uuid, integer);
-- +goose StatementBegin
drop policy if exists messages_delete on messages;
create policy messages_delete on messages for delete
    using (space_id = nacho_space()
        and ((select s.purge_started_at is not null from spaces s where s.id = nacho_space())
            or exists (select 1 from conversations c
                       where c.space_id = messages.space_id and c.id = messages.conversation_id
                         and c.deleted_at is not null)));
-- +goose StatementEnd
drop view if exists conversation_periods;
alter table message_forwards drop column if exists expired;
alter table messages drop column if exists expired_reply_seq, drop column if exists expired_at;
alter table conversations drop constraint if exists conversations_retention_check;
alter table conversations
    drop column if exists expired_before,
    drop column if exists expired_seq,
    drop column if exists retention_from,
    drop column if exists retention_before_days,
    drop column if exists retention_before_own,
    drop column if exists retention_days,
    drop column if exists retention_own;
alter table spaces drop constraint if exists spaces_retention_check;
alter table spaces
    drop column if exists direct_retention_from,
    drop column if exists direct_retention_before_days,
    drop column if exists direct_retention_days,
    drop column if exists channel_retention_from,
    drop column if exists channel_retention_before_days,
    drop column if exists channel_retention_days;
