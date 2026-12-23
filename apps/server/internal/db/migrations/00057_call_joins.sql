-- +goose Up

-- With which session somebody joins a call (specification 3.29, #175): the end of a session takes out of a call whoever
-- joined it with that session, and nobody who is in it with another one. api writes the row when it hands out the token
-- for the media server, one per session and call. The token names the row by its random id, which everybody in the call
-- can read there; the session stays here. A token of a pod of the previous release names no row, and whoever joined
-- with one is left alone. session_id refers to no row of sessions: whatever ends sessions deletes them first and then
-- asks which calls they were in (nacho_end_call_joins). The rows go with that, and with the end of the call.
create table call_joins (
    space_id   uuid not null references spaces (id) on delete cascade,
    call_id    uuid not null,
    session_id uuid not null,
    id         uuid not null default gen_random_uuid(),
    member_id  uuid not null,
    primary key (space_id, call_id, session_id),
    unique (space_id, call_id, id),
    foreign key (space_id, call_id) references calls (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

create index call_joins_session_idx on call_joins (session_id);

alter table call_joins enable row level security;

create policy call_joins_select on call_joins for select
    using (space_id = nacho_space());
create policy call_joins_insert on call_joins for insert
    with check (space_id = nacho_space());
create policy call_joins_update on call_joins for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy call_joins_delete on call_joins for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on call_joins to nacho_app;

-- Forgets with which calls sessions that have ended were joined, across all Spaces, since a session belongs to none, and
-- returns the calls among them that still run: whoever ended the sessions queues that their people are taken out, in the
-- same transaction. A session that still exists is passed over. The rows are locked in the order of their key, as the
-- end of a call does (ForgetCallJoins), so that the two never wait for each other. Returns IDs only.
-- +goose StatementBegin
create function nacho_end_call_joins(ended uuid[])
    returns table (space_id uuid, conversation_id uuid, call_id uuid, member_id uuid, join_id uuid)
    language sql volatile security definer
    set search_path = public, pg_temp
    as $$
        with held as (
            select j.space_id, j.call_id, j.session_id
            from call_joins j
            where j.session_id = any (ended)
              and not exists (select 1 from sessions s where s.id = j.session_id)
            order by j.space_id, j.call_id, j.session_id
            for update
        ),
        gone as (
            delete from call_joins j
            using held h
            where j.space_id = h.space_id
              and j.call_id = h.call_id
              and j.session_id = h.session_id
            returning j.space_id, j.call_id, j.member_id, j.id
        )
        select g.space_id, c.conversation_id, g.call_id, g.member_id, g.id
        from gone g
        join calls c on c.space_id = g.space_id and c.id = g.call_id
        where c.ended_at is null
    $$;
-- +goose StatementEnd

revoke all on function nacho_end_call_joins(uuid[]) from public;
grant execute on function nacho_end_call_joins(uuid[]) to nacho_app;

-- +goose Down
drop function nacho_end_call_joins(uuid[]);
drop table call_joins;
