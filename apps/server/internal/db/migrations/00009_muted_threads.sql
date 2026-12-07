-- +goose Up

-- Followed threads of a muted conversation no longer count toward the unread count of the Space, like its
-- messages (specification 3.14). The columns and privileges of the view stay: pods of the previous release
-- read it unchanged and already count like the new ones.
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

-- +goose Down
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
    group by m.space_id, m.id;
