-- +goose Up

-- Custom slash commands (specification 3.10): a Space's own command calls an address of the team's systems and answers
-- as one bot of the Space. The name is stored in lower case and is unique in the Space; one that a built-in command
-- takes after an upgrade stays, listed as disabled. secret is the signing secret, sealed with the keys of the
-- application (internal/secret): the server needs it in plain text for every call, so a hash would not do. version is
-- the ETag of what the form of a command saves.
create table custom_commands (
    space_id    uuid        not null references spaces (id) on delete cascade,
    id          uuid        not null,
    name        text        not null,
    description text        not null default '',
    usage_hint  text        not null default '',
    url         text        not null,
    mentions    boolean     not null default false,
    member_id   uuid        not null,
    secret      bytea       not null,
    created_by  uuid        not null,
    created_at  timestamptz not null default now(),
    version     integer     not null default 1,
    primary key (space_id, id),
    unique (space_id, name),
    foreign key (space_id, member_id) references bots (space_id, member_id) on delete cascade,
    foreign key (space_id, created_by) references memberships (space_id, id)
);

-- The address a command's service answers through later (responseUrl), one per call: bound to the conversation and the
-- thread the command ran in and to the member who ran it, whose account account_id is: what comes through the address
-- is checked as if they wrote it. Valid until expires_at and for uses_left more messages. Only the hash of its secret is
-- stored.
create table command_responses (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    command_id      uuid        not null,
    conversation_id uuid        not null,
    thread_root_id  uuid,
    member_id       uuid        not null,
    account_id      uuid        not null,
    secret_hash     bytea       not null,
    uses_left       integer     not null check (uses_left >= 0),
    expires_at      timestamptz not null,
    primary key (space_id, id),
    foreign key (space_id, command_id) references custom_commands (space_id, id) on delete cascade,
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

create index command_responses_expires_idx on command_responses (expires_at);

alter table custom_commands enable row level security;
alter table command_responses enable row level security;

create policy custom_commands_select on custom_commands for select
    using (space_id = nacho_space());
create policy custom_commands_insert on custom_commands for insert
    with check (space_id = nacho_space());
create policy custom_commands_update on custom_commands for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy custom_commands_delete on custom_commands for delete
    using (space_id = nacho_space());

create policy command_responses_select on command_responses for select
    using (space_id = nacho_space());
create policy command_responses_insert on command_responses for insert
    with check (space_id = nacho_space());
create policy command_responses_update on command_responses for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy command_responses_delete on command_responses for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on custom_commands to nacho_app;
grant select, insert, update, delete on command_responses to nacho_app;

-- The answer address of a call, before anybody knows its Space: only while it is valid and has uses left, its command
-- still there, its bot not removed, the member who ran it still active with the same account, and neither the
-- conversation nor the Space deleted. The caller compares the hash of the secret it was given with the one returned, in
-- constant time. Like nacho_incoming_webhook, it runs with the privileges of its owner.
-- +goose StatementBegin
create function nacho_command_response(response uuid)
    returns setof command_responses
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

-- Answer addresses that ran out, across all Spaces, a batch at a time; rows somebody holds are left for the next run.
-- +goose StatementBegin
create function nacho_remove_expired_command_responses(expired_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with expired as (
            select space_id, id
            from command_responses
            where expires_at < expired_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from command_responses r
            using expired
            where r.space_id = expired.space_id and r.id = expired.id
              and r.expires_at < expired_before
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

revoke all on function nacho_command_response(uuid) from public;
revoke all on function nacho_remove_expired_command_responses(timestamptz, integer) from public;
grant execute on function nacho_command_response(uuid) to nacho_app;
grant execute on function nacho_remove_expired_command_responses(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_remove_expired_command_responses(timestamptz, integer);
drop function nacho_command_response(uuid);
drop table command_responses;
drop table custom_commands;
