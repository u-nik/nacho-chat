-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00065: the migration never holds spaces and what reads it at once. Every
-- statement can run again.

-- +goose Up

-- Since when a platform admin has suspended the Space, and why; null while it is not (specification 3.37). Nobody but
-- its Owners gets into a suspended Space, and nothing is sent, received or notified there.
alter table spaces
    add column if not exists suspended_at      timestamptz,
    add column if not exists suspension_reason text;
-- +goose StatementBegin
alter table spaces drop constraint if exists spaces_suspension_check;
alter table spaces add constraint spaces_suspension_check check ((suspended_at is null) = (suspension_reason is null));
-- +goose StatementEnd

-- A scheduled message can fail for it. Every row there is satisfies the wider check: `not valid` spares the scan under the
-- lock, and every row written from now on is checked.
alter table scheduled_messages
    drop constraint if exists scheduled_messages_failure_check,
    add constraint scheduled_messages_failure_check check (failure in ('not_member', 'space_suspended', 'no_access',
        'archived', 'mention_not_allowed', 'posting_restricted', 'thread_gone', 'invalid', 'error')) not valid;

-- Whatever leaves out the Spaces that are deleted leaves out the suspended ones as well: what an account sees across its
-- Spaces, and every address and token that leads into one. The definitions are the same otherwise.
-- +goose StatementBegin
create or replace view own_conversations with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, mine.conversation_id, coalesce(mine.unread, 0)::bigint as unread,
           coalesce(mine.mentions, 0)::bigint as mentions, coalesce(mine.muted, false) as muted
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null and s.suspended_at is null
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

-- +goose StatementBegin
create or replace view own_threads with (security_barrier = true, security_invoker = false) as
    select m.space_id, m.id as member_id, count(*)::bigint as unread
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null and s.suspended_at is null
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

-- +goose StatementBegin
create or replace view own_notifications with (security_barrier = true, security_invoker = false) as
    select n.space_id, n.member_id, n.conversation_id, n.message_id,
           (case when n.reminder then 'reminder' else n.kind end)::text as kind, n.created_at
    from memberships m
    join spaces s on s.id = m.space_id and s.deleted_at is null and s.suspended_at is null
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
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_bot_of_token(presented bytea) returns setof api_tokens
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select t.*
        from api_tokens t
        join memberships m on m.space_id = t.space_id and m.id = t.member_id
        join spaces s on s.id = t.space_id
        where t.token_hash = presented
          and t.revoked_at is null
          and (t.expires_at is null or t.expires_at > now())
          and m.kind = 'bot'
          and m.status = 'active'
          and s.deleted_at is null and s.suspended_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_incoming_webhook(webhook uuid) returns setof incoming_webhooks
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select w.*
        from incoming_webhooks w
        join memberships m on m.space_id = w.space_id and m.id = w.member_id
        join conversations c on c.space_id = w.space_id and c.id = w.conversation_id
        join conversation_members cm on cm.space_id = w.space_id and cm.conversation_id = w.conversation_id
            and cm.member_id = w.member_id
        join spaces s on s.id = w.space_id
        where w.id = webhook
          and w.revoked_at is null
          and m.kind = 'bot'
          and m.status = 'active'
          and c.deleted_at is null
          and s.deleted_at is null and s.suspended_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_command_response(response uuid) returns setof command_responses
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select r.*
        from command_responses r
        join custom_commands c on c.space_id = r.space_id and c.id = r.command_id
        join memberships caller on caller.space_id = r.space_id and caller.id = r.member_id
        join memberships bot on bot.space_id = c.space_id and bot.id = c.member_id
        join conversations conv on conv.space_id = r.space_id and conv.id = r.conversation_id
        join spaces s on s.id = r.space_id
        where r.id = response
          and r.uses_left > 0
          and r.expires_at > now()
          and caller.kind = 'person'
          and caller.status = 'active'
          and caller.account_id = r.account_id
          and bot.kind = 'bot'
          and bot.status = 'active'
          and conv.deleted_at is null
          and s.deleted_at is null and s.suspended_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_workflow_hook(activation uuid) returns setof workflow_channels
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select wc.*
        from workflow_channels wc
        join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
        join spaces s on s.id = wc.space_id
        where wc.id = activation
          and wc.secret_hash is not null
          and c.deleted_at is null
          and s.deleted_at is null and s.suspended_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_channel_invitation(presented bytea)
    returns table (space_id uuid, invitation_id uuid, conversation_id uuid, space_name text, space_icon text,
                   channel_name text, expires_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select i.space_id, i.id, i.conversation_id, s.name, s.icon, c.name, i.expires_at
        from channel_invitations i
        join spaces s on s.id = i.space_id and s.deleted_at is null and s.suspended_at is null
        join conversations c on c.space_id = i.space_id and c.id = i.conversation_id
        where i.token_hash = presented
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
          and c.kind in ('public', 'private')
          and c.archived_at is null
          and c.deleted_at is null
          and not c.is_main
          and not c.posting_restricted
          and not exists (select 1 from shared_conversations l
                          where l.space_id = i.space_id and l.conversation_id = i.conversation_id
                            and l.ended_at is null)
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_joinable_spaces()
    returns table (space_id uuid, name text, icon text, icon_image_id uuid, domain text)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select s.id, s.name, s.icon, s.icon_image_id, d.display
        from accounts a
        join space_domains d on d.state = 'proven'
            and (d.domain = nacho_address_domain(a.email) or d.display = nacho_address_domain(a.email))
        join spaces s on s.id = d.space_id and s.deleted_at is null and s.suspended_at is null
        where a.id = nacho_account()
          and a.deleted_at is null
          and a.email_confirmed_at is not null
          and not exists (select 1 from memberships m where m.space_id = s.id and m.account_id = a.id)
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_space_domains_due(max_rows integer) returns table (space_id uuid, domain_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select d.space_id, d.id
        from space_domains d
        join spaces s on s.id = d.space_id and s.deleted_at is null and s.suspended_at is null
        where d.next_check_at <= now()
        order by d.next_check_at, d.space_id, d.id
        limit max_rows
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_guests_due(max_rows integer) returns table (space_id uuid, member_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select m.space_id, m.id
        from memberships m
        join spaces s on s.id = m.space_id and s.deleted_at is null and s.suspended_at is null
        where m.guest_until <= now()
          and m.role = 'guest'
          and m.status = 'active'
        order by m.guest_until, m.space_id, m.id
        limit max_rows
    $$;
-- +goose StatementEnd

-- What platform admins did to which Space or account (specification 3.37). An entry names both by their ID only: no name, no
-- address. It belongs to no Space and outlives the Space and the account it is about, so nothing refers to them. The
-- application adds entries and cannot read, change or remove any; the job platform_audit_cleanup removes old ones.
create table if not exists platform_audit_events (
    id          uuid        primary key,
    actor_id    uuid        not null,
    action      text        not null,
    target_type text        not null,
    target_id   uuid,
    data        jsonb       not null default '{}',
    created_at  timestamptz not null default now()
);
create index if not exists platform_audit_events_created_idx on platform_audit_events (created_at);
alter table platform_audit_events enable row level security;
-- +goose StatementBegin
drop policy if exists platform_audit_events_insert on platform_audit_events;
create policy platform_audit_events_insert on platform_audit_events for insert with check (true);
-- +goose StatementEnd
revoke all on platform_audit_events from nacho_app;
grant insert on platform_audit_events to nacho_app;

-- +goose StatementBegin
create or replace function nacho_remove_old_platform_events(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with old as (
            select id from platform_audit_events where created_at < created_before order by id limit max_rows
            for update skip locked
        ), removed as (
            delete from platform_audit_events e using old where e.id = old.id returning 1
        )
        select count(*)::integer from removed
    $$;
revoke all on function nacho_remove_old_platform_events(timestamptz, integer) from public;
grant execute on function nacho_remove_old_platform_events(timestamptz, integer) to nacho_app;
-- +goose StatementEnd

-- What a platform admin sees of the Spaces of the installation, and nothing else of them: the newest first, page by page;
-- before_id is the last one of the previous page. wanted asks for one Space, search for those whose name or slug
-- contains it. Members count without bots and guests, and storage_used is what counts toward the quota, both as an Owner
-- sees them (CountMembersAndGuests, SumFileSizes). The IDs of messages are in the order of their time (5.6).
-- +goose StatementBegin
create or replace function nacho_platform_spaces(wanted uuid, search text, before_id uuid, uploading_since timestamptz,
                                                 max_rows integer)
    returns table (space_id uuid, name text, slug text, plan text, created_at timestamptz, deleted_at timestamptz,
                   purge_at timestamptz, purge_started_at timestamptz, suspended_at timestamptz, suspension_reason text,
                   members integer, guests integer, storage_used bigint, last_message_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        with page as (
            select *
            from spaces s
            where (wanted is null or s.id = wanted)
              and (before_id is null or s.id < before_id)
              and (search = ''
                   or position(lower(search collate "pg_c_utf8") in lower(s.name collate "pg_c_utf8")) > 0
                   or position(lower(search collate "pg_c_utf8") in s.slug) > 0)
            order by s.id desc
            limit max_rows
        )
        select p.id, p.name, p.slug, p.plan, p.created_at, p.deleted_at, p.purge_at, p.purge_started_at, p.suspended_at,
               p.suspension_reason, people.members, people.guests, stored.used, latest.created_at
        from page p
        cross join lateral (
            select (count(*) filter (where m.role <> 'guest'))::integer as members,
                   (count(*) filter (where m.role = 'guest'))::integer as guests
            from memberships m
            where m.space_id = p.id and m.status = 'active' and m.kind = 'person'
        ) people
        cross join lateral (
            select coalesce(sum(f.size), 0)::bigint as used
            from files f
            where f.space_id = p.id
              and f.arrived is not false
              and f.deleted_at is null
              and (f.status <> 'uploading' or f.message_id is not null or f.created_at > uploading_since)
        ) stored
        left join lateral (
            select msg.created_at from messages msg where msg.space_id = p.id order by msg.id desc limit 1
        ) latest on true
        order by p.id desc
    $$;
revoke all on function nacho_platform_spaces(uuid, text, uuid, timestamptz, integer) from public;
grant execute on function nacho_platform_spaces(uuid, text, uuid, timestamptz, integer) to nacho_app;
-- +goose StatementEnd

-- The Owners of a Space with name and address: whom a platform admin writes to.
-- +goose StatementBegin
create or replace function nacho_platform_space_owners(wanted uuid) returns table (name text, email text)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select coalesce(nullif(m.display_name, ''), a.name), a.email
        from memberships m
        join accounts a on a.id = m.account_id and a.deleted_at is null
        where m.space_id = wanted and m.role = 'owner' and m.status = 'active'
        order by m.created_at, m.id
        limit 100
    $$;
revoke all on function nacho_platform_space_owners(uuid) from public;
grant execute on function nacho_platform_space_owners(uuid) to nacho_app;
-- +goose StatementEnd

-- Whether there is an account with an address, when it last signed in as far as that is known, and in how many Spaces it
-- is; not in which. Nacho keeps no history of sign-ins (specification 4.3): what is known are the sessions that still
-- hold and the browsers the account signed in to with its password.
-- +goose StatementBegin
create or replace function nacho_platform_account(address text)
    returns table (account_id uuid, last_signed_in_at timestamptz, spaces integer)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select a.id,
               greatest((select max(v.created_at) from sessions v where v.account_id = a.id and v.expires_at > now()),
                        (select max(b.created_at) from account_browsers b
                         where b.account_id = a.id and b.expires_at > now())),
               (select count(*)::integer
                from memberships m
                join spaces s on s.id = m.space_id and s.deleted_at is null
                where m.account_id = a.id and m.status = 'active')
        from accounts a
        where lower(a.email) = lower(address collate "pg_c_utf8")
          and a.email <> ''
          and a.deleted_at is null
    $$;
revoke all on function nacho_platform_account(text) from public;
grant execute on function nacho_platform_account(text) to nacho_app;
-- +goose StatementEnd

-- +goose Down
drop function if exists nacho_platform_account(text);
drop function if exists nacho_platform_space_owners(uuid);
drop function if exists nacho_platform_spaces(uuid, text, uuid, timestamptz, integer);
drop function if exists nacho_remove_old_platform_events(timestamptz, integer);
drop table if exists platform_audit_events;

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

-- +goose StatementBegin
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
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_bot_of_token(presented bytea) returns setof api_tokens
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select t.*
        from api_tokens t
        join memberships m on m.space_id = t.space_id and m.id = t.member_id
        join spaces s on s.id = t.space_id
        where t.token_hash = presented
          and t.revoked_at is null
          and (t.expires_at is null or t.expires_at > now())
          and m.kind = 'bot'
          and m.status = 'active'
          and s.deleted_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_incoming_webhook(webhook uuid) returns setof incoming_webhooks
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select w.*
        from incoming_webhooks w
        join memberships m on m.space_id = w.space_id and m.id = w.member_id
        join conversations c on c.space_id = w.space_id and c.id = w.conversation_id
        join conversation_members cm on cm.space_id = w.space_id and cm.conversation_id = w.conversation_id
            and cm.member_id = w.member_id
        join spaces s on s.id = w.space_id
        where w.id = webhook
          and w.revoked_at is null
          and m.kind = 'bot'
          and m.status = 'active'
          and c.deleted_at is null
          and s.deleted_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_command_response(response uuid) returns setof command_responses
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select r.*
        from command_responses r
        join custom_commands c on c.space_id = r.space_id and c.id = r.command_id
        join memberships caller on caller.space_id = r.space_id and caller.id = r.member_id
        join memberships bot on bot.space_id = c.space_id and bot.id = c.member_id
        join conversations conv on conv.space_id = r.space_id and conv.id = r.conversation_id
        join spaces s on s.id = r.space_id
        where r.id = response
          and r.uses_left > 0
          and r.expires_at > now()
          and caller.kind = 'person'
          and caller.status = 'active'
          and caller.account_id = r.account_id
          and bot.kind = 'bot'
          and bot.status = 'active'
          and conv.deleted_at is null
          and s.deleted_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_workflow_hook(activation uuid) returns setof workflow_channels
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select wc.*
        from workflow_channels wc
        join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
        join spaces s on s.id = wc.space_id
        where wc.id = activation
          and wc.secret_hash is not null
          and c.deleted_at is null
          and s.deleted_at is null
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_channel_invitation(presented bytea)
    returns table (space_id uuid, invitation_id uuid, conversation_id uuid, space_name text, space_icon text,
                   channel_name text, expires_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select i.space_id, i.id, i.conversation_id, s.name, s.icon, c.name, i.expires_at
        from channel_invitations i
        join spaces s on s.id = i.space_id and s.deleted_at is null
        join conversations c on c.space_id = i.space_id and c.id = i.conversation_id
        where i.token_hash = presented
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
          and c.kind in ('public', 'private')
          and c.archived_at is null
          and c.deleted_at is null
          and not c.is_main
          and not c.posting_restricted
          and not exists (select 1 from shared_conversations l
                          where l.space_id = i.space_id and l.conversation_id = i.conversation_id
                            and l.ended_at is null)
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_joinable_spaces()
    returns table (space_id uuid, name text, icon text, icon_image_id uuid, domain text)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select s.id, s.name, s.icon, s.icon_image_id, d.display
        from accounts a
        join space_domains d on d.state = 'proven'
            and (d.domain = nacho_address_domain(a.email) or d.display = nacho_address_domain(a.email))
        join spaces s on s.id = d.space_id and s.deleted_at is null
        where a.id = nacho_account()
          and a.deleted_at is null
          and a.email_confirmed_at is not null
          and not exists (select 1 from memberships m where m.space_id = s.id and m.account_id = a.id)
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_space_domains_due(max_rows integer) returns table (space_id uuid, domain_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select d.space_id, d.id
        from space_domains d
        join spaces s on s.id = d.space_id and s.deleted_at is null
        where d.next_check_at <= now()
        order by d.next_check_at, d.space_id, d.id
        limit max_rows
    $$;
-- +goose StatementEnd

-- +goose StatementBegin
create or replace function nacho_guests_due(max_rows integer) returns table (space_id uuid, member_id uuid)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select m.space_id, m.id
        from memberships m
        join spaces s on s.id = m.space_id and s.deleted_at is null
        where m.guest_until <= now()
          and m.role = 'guest'
          and m.status = 'active'
        order by m.guest_until, m.space_id, m.id
        limit max_rows
    $$;
-- +goose StatementEnd

update scheduled_messages set failure = 'not_member' where failure = 'space_suspended';
alter table scheduled_messages
    drop constraint if exists scheduled_messages_failure_check,
    add constraint scheduled_messages_failure_check check (failure in ('not_member', 'no_access', 'archived',
        'mention_not_allowed', 'posting_restricted', 'thread_gone', 'invalid', 'error')) not valid;

alter table spaces drop constraint if exists spaces_suspension_check;
alter table spaces drop column if exists suspension_reason, drop column if exists suspended_at;
