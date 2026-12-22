-- +goose Up

-- Connected applications (specification 3.30, 5.3): a person lets an application, such as the assistant they use, act
-- in Nacho as them, in the Spaces they choose. A connection belongs to the account; it reaches a Space only while the
-- Space lets its members connect applications.
alter table spaces add column members_may_connect_apps boolean not null default false;

-- client_id is how the application introduces itself: the address of its metadata document, or the name the
-- installation gave it. application and host are what the person confirmed: the name of the application and the host
-- its identity comes from, empty for an application named by the installation. scopes is what the person allowed.
-- identity_provider is the provider of the sign-in the connection was allowed in, empty for Nacho's own. code_hash is
-- the code the connection was made from: a second attempt with it ends the connection. last_used_at is rounded down to
-- the hour. expires_at moves with the use, up to 90 days after created_at.
create table app_connections (
    id                uuid        primary key,
    account_id        uuid        not null references accounts (id) on delete cascade,
    client_id         text        not null,
    application       text        not null,
    host              text        not null default '',
    scopes            text[]      not null,
    identity_provider text        not null default '',
    code_hash         bytea       not null unique,
    created_at        timestamptz not null default now(),
    last_used_at      timestamptz,
    expires_at        timestamptz not null,
    unique (account_id, id)
);

create index app_connections_expires_at_idx on app_connections (expires_at);

-- The Spaces a connection was allowed in.
create table app_connection_spaces (
    space_id      uuid not null references spaces (id) on delete cascade,
    connection_id uuid not null,
    account_id    uuid not null,
    primary key (space_id, connection_id),
    foreign key (account_id, connection_id) references app_connections (account_id, id) on delete cascade
);

create index app_connection_spaces_connection_idx on app_connection_spaces (account_id, connection_id);

-- What the person confirmed, until the application exchanges it for a connection: once and within two minutes. Only the
-- hash of the code is stored; challenge is the SHA-256 of the application's verifier (PKCE).
create table app_connection_codes (
    code_hash         bytea       primary key,
    account_id        uuid        not null references accounts (id) on delete cascade,
    client_id         text        not null,
    application       text        not null,
    host              text        not null default '',
    redirect_uri      text        not null,
    resource          text        not null,
    challenge         bytea       not null,
    scopes            text[]      not null,
    space_ids         uuid[]      not null,
    identity_provider text        not null default '',
    expires_at        timestamptz not null,
    created_at        timestamptz not null default now()
);

create index app_connection_codes_account_idx on app_connection_codes (account_id);
create index app_connection_codes_expires_at_idx on app_connection_codes (expires_at);

-- The tokens of a connection, as hashes. A refresh token is exchanged once; the row stays with used_at, so that a
-- second attempt with it is recognized and ends the connection.
create table app_connection_tokens (
    token_hash    bytea       primary key,
    connection_id uuid        not null,
    account_id    uuid        not null,
    kind          text        not null check (kind in ('access', 'refresh')),
    expires_at    timestamptz not null,
    used_at       timestamptz,
    created_at    timestamptz not null default now(),
    foreign key (account_id, connection_id) references app_connections (account_id, id) on delete cascade
);

create index app_connection_tokens_connection_idx on app_connection_tokens (account_id, connection_id);
create index app_connection_tokens_expires_at_idx on app_connection_tokens (expires_at);

-- An account sees its own connections. A Space sees which connections reach it, and nothing else of them; only the
-- account adds a Space, and only one it is an active member of. Whoever takes the person out of a Space, or the person
-- who leaves it, takes it out of their connections.
alter table app_connections enable row level security;
alter table app_connection_spaces enable row level security;
alter table app_connection_codes enable row level security;
alter table app_connection_tokens enable row level security;

create policy app_connections_select on app_connections for select
    using (account_id = nacho_account());
create policy app_connections_insert on app_connections for insert
    with check (account_id = nacho_account());
create policy app_connections_update on app_connections for update
    using (account_id = nacho_account()) with check (account_id = nacho_account());

create policy app_connection_spaces_select on app_connection_spaces for select
    using (space_id = nacho_space() or account_id = nacho_account());
create policy app_connection_spaces_insert on app_connection_spaces for insert
    with check (account_id = nacho_account()
        and exists (select 1 from memberships m
                    where m.space_id = app_connection_spaces.space_id and m.account_id = nacho_account()
                      and m.status = 'active'));
create policy app_connection_spaces_delete on app_connection_spaces for delete
    using (space_id = nacho_space() or account_id = nacho_account());

create policy app_connection_codes_select on app_connection_codes for select
    using (account_id = nacho_account());
create policy app_connection_codes_insert on app_connection_codes for insert
    with check (account_id = nacho_account());
create policy app_connection_codes_delete on app_connection_codes for delete
    using (account_id = nacho_account());

create policy app_connection_tokens_select on app_connection_tokens for select
    using (account_id = nacho_account());
create policy app_connection_tokens_insert on app_connection_tokens for insert
    with check (account_id = nacho_account());
create policy app_connection_tokens_update on app_connection_tokens for update
    using (account_id = nacho_account()) with check (account_id = nacho_account());
create policy app_connection_tokens_delete on app_connection_tokens for delete
    using (account_id = nacho_account());

-- Whose code or token somebody presents, before the account is known. Like the tasks of 00002, these run with the
-- privileges of their owner; they answer only whoever presents the hash of the secret, with the row it names.
-- +goose StatementBegin
create function nacho_connection_code(presented bytea)
    returns setof app_connection_codes
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select c.* from app_connection_codes c where c.code_hash = presented $$;
-- +goose StatementEnd

-- The connection made from a code: whoever presents the code again gets it ended.
-- +goose StatementBegin
create function nacho_connection_of_code(presented bytea)
    returns setof app_connections
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select c.* from app_connections c where c.code_hash = presented $$;
-- +goose StatementEnd

-- A token that has not run out, of a connection and an account that still are: an access token, a refresh token, and
-- also a refresh token that was used already, whose connection the caller ends.
-- +goose StatementBegin
create function nacho_connection_token(presented bytea)
    returns setof app_connection_tokens
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select t.*
        from app_connection_tokens t
        join app_connections c on c.id = t.connection_id and c.account_id = t.account_id
        join accounts a on a.id = c.account_id
        where t.token_hash = presented
          and t.expires_at > now()
          and c.expires_at > now()
          and a.deleted_at is null
    $$;
-- +goose StatementEnd

-- Ends connections of an account, and with them their tokens: one of them, the ones allowed in a sign-in through a
-- provider, or all with neither given; then the codes it has not exchanged yet go as well. Each Space a connection
-- reached notes the end in its audit log, in the same statement; actor says that the person ended it. The caller knows
-- whose account it is: the person of the session, the owner of the token presented, or a change of the password.
-- +goose StatementBegin
create function nacho_end_connections(owner uuid, only_connection uuid, only_provider text, reason text, by_person boolean)
    returns integer
    language sql volatile security definer
    set search_path = public, pg_temp
    as $$
        delete from app_connection_codes c
        where c.account_id = owner
          and only_connection is null
          and (only_provider is null or c.identity_provider = only_provider);

        with ending as (
            select c.id, c.account_id, c.application, c.host
            from app_connections c
            where c.account_id = owner
              and (only_connection is null or c.id = only_connection)
              and (only_provider is null or c.identity_provider = only_provider)
            order by c.id
            for update),
        noted as (
            insert into audit_events (space_id, id, actor_id, action, target_type, target_id, data)
            select s.space_id, gen_random_uuid(), case when by_person then m.id end, 'connection.ended', 'connection', e.id,
                   jsonb_build_object('member', m.id, 'application', e.application, 'host', e.host, 'reason', reason)
            from ending e
            join app_connection_spaces s on s.account_id = e.account_id and s.connection_id = e.id
            join memberships m on m.space_id = s.space_id and m.account_id = e.account_id
            returning 1),
        removed as (
            delete from app_connections c
            using ending e
            where c.id = e.id
            returning 1)
        select (select count(*) from removed)::integer
    $$;
-- +goose StatementEnd

-- Removes what has run out: connections nobody used for 30 days or that are 90 days old, codes and tokens, at most
-- max_rows of each. A row somebody holds waits for the next time. Returns how many connections ended.
-- +goose StatementBegin
create function nacho_remove_expired_connections(max_rows integer)
    returns integer
    language sql volatile security definer
    set search_path = public, pg_temp
    as $$
        with due as (
            select c.code_hash
            from app_connection_codes c
            where c.expires_at <= now()
            order by c.expires_at
            limit max_rows
            for update skip locked)
        delete from app_connection_codes c using due d where c.code_hash = d.code_hash;
        with due as (
            select t.token_hash
            from app_connection_tokens t
            where t.expires_at <= now()
            order by t.expires_at
            limit max_rows
            for update skip locked)
        delete from app_connection_tokens t using due d where t.token_hash = d.token_hash;
        with due as (
            select c.id, c.account_id
            from app_connections c
            where c.expires_at <= now()
            order by c.expires_at
            limit max_rows
            for update skip locked)
        select coalesce(sum(nacho_end_connections(d.account_id, d.id, null, 'expired', false)), 0)::integer from due d
    $$;
-- +goose StatementEnd

revoke all on function nacho_connection_code(bytea) from public;
revoke all on function nacho_connection_of_code(bytea) from public;
revoke all on function nacho_connection_token(bytea) from public;
revoke all on function nacho_end_connections(uuid, uuid, text, text, boolean) from public;
revoke all on function nacho_remove_expired_connections(integer) from public;
grant execute on function nacho_connection_code(bytea) to nacho_app;
grant execute on function nacho_connection_of_code(bytea) to nacho_app;
grant execute on function nacho_connection_token(bytea) to nacho_app;
grant execute on function nacho_end_connections(uuid, uuid, text, text, boolean) to nacho_app;
grant execute on function nacho_remove_expired_connections(integer) to nacho_app;

grant select, insert, update on app_connections to nacho_app;
grant select, insert, delete on app_connection_spaces to nacho_app;
grant select, insert, delete on app_connection_codes to nacho_app;
grant select, insert, update, delete on app_connection_tokens to nacho_app;

-- +goose Down
drop function nacho_remove_expired_connections(integer);
drop function nacho_end_connections(uuid, uuid, text, text, boolean);
drop function nacho_connection_token(bytea);
drop function nacho_connection_of_code(bytea);
drop function nacho_connection_code(bytea);
drop table app_connection_tokens;
drop table app_connection_codes;
drop table app_connection_spaces;
drop table app_connections;
alter table spaces drop column members_may_connect_apps;
