-- +goose Up

-- Whoever leaves a channel now loses their thread subscriptions and notifications there in the same
-- transaction (specification 3.8, 3.14). Until this release they kept both, hidden by a join with
-- conversation_members and never deleted. This function removes those leftover rows across all Spaces, at
-- most max_rows of each table per call, and returns how many there were; the job left_channel_cleanup calls
-- it until nothing is left (migrations stay short).
-- The function locks no Space and no conversation: it skips rows that someone holds. It holds its rows first
-- and deletes them in a second statement that looks again: whoever came back to the channel in between and
-- follows the thread again, by a reply for example, keeps the row.
-- +goose StatementBegin
create function nacho_forget_left_channels(max_rows integer) returns integer
    language plpgsql security definer
    set search_path = public, pg_temp
    as $$
    declare
        held_spaces  uuid[];
        held_members uuid[];
        held_roots   uuid[];
        held_messages uuid[];
        removed integer := 0;
        step    integer;
    begin
        select array_agg(held.space_id), array_agg(held.member_id), array_agg(held.root_id)
        into held_spaces, held_members, held_roots
        from (select ts.space_id, ts.member_id, ts.root_id
              from thread_subscriptions ts
              where not exists (select 1 from conversation_members cm
                                where cm.space_id = ts.space_id
                                  and cm.conversation_id = ts.conversation_id
                                  and cm.member_id = ts.member_id)
              limit max_rows
              for update of ts skip locked) held;
        delete from thread_subscriptions ts
        using unnest(held_spaces, held_members, held_roots) as held(space_id, member_id, root_id)
        where ts.space_id = held.space_id
          and ts.member_id = held.member_id
          and ts.root_id = held.root_id
          and not exists (select 1 from conversation_members cm
                          where cm.space_id = ts.space_id
                            and cm.conversation_id = ts.conversation_id
                            and cm.member_id = ts.member_id);
        get diagnostics step = row_count;
        removed := removed + step;

        select array_agg(held.space_id), array_agg(held.member_id), array_agg(held.message_id)
        into held_spaces, held_members, held_messages
        from (select n.space_id, n.member_id, n.message_id
              from notifications n
              where not exists (select 1 from conversation_members cm
                                where cm.space_id = n.space_id
                                  and cm.conversation_id = n.conversation_id
                                  and cm.member_id = n.member_id)
              limit max_rows
              for update of n skip locked) held;
        delete from notifications n
        using unnest(held_spaces, held_members, held_messages) as held(space_id, member_id, message_id)
        where n.space_id = held.space_id
          and n.member_id = held.member_id
          and n.message_id = held.message_id
          and not exists (select 1 from conversation_members cm
                          where cm.space_id = n.space_id
                            and cm.conversation_id = n.conversation_id
                            and cm.member_id = n.member_id);
        get diagnostics step = row_count;
        return removed + step;
    end
    $$;
-- +goose StatementEnd

revoke all on function nacho_forget_left_channels(integer) from public;
grant execute on function nacho_forget_left_channels(integer) to nacho_app;

-- The job that calls the function, once: enqueued here, in the transaction of the migration, so that it
-- exists exactly if the migration ran. It starts an hour later, a margin for the rollout and not a guarantee:
-- a pod of the previous release that still runs then can leave such rows behind after the job, and a worker
-- of the previous release does not know the job. Rows the job does not reach stay hidden and go when their
-- member comes back to the channel. A database that is being set up has no job queue yet (its tables follow
-- the application's) and no leftover rows either: there is nothing to enqueue.
-- +goose StatementBegin
do $$
begin
    if to_regclass('river.river_job') is not null then
        insert into river.river_job (state, kind, args, max_attempts, queue, scheduled_at)
        values ('scheduled', 'left_channel_cleanup', '{}', 25, 'default', now() + interval '1 hour');
    end if;
end
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
do $$
begin
    if to_regclass('river.river_job') is not null then
        delete from river.river_job
        where kind = 'left_channel_cleanup'
          and state in ('available', 'retryable', 'scheduled');
    end if;
end
$$;
-- +goose StatementEnd
drop function nacho_forget_left_channels(integer);
