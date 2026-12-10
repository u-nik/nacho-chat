-- +goose Up

-- Bots and their tokens (specification 3.22, 5.3). A bot is a member of a Space without an account: a row in
-- memberships of the kind 'bot', with its name as display_name and the role Member. What only a bot has lives in
-- bots. Its picture is the member's picture of 00017 (member_avatars, memberships.avatar_id): a bot lives in one
-- Space only, so the picture it shows there is the only one it has. Removing a bot ends its membership like that
-- of a person: the row stays, so that what it wrote keeps its author.
alter table memberships
    add column kind text not null default 'person' check (kind in ('person', 'bot'));
alter table memberships
    add constraint memberships_bot_without_account check (kind = 'person' or account_id is null);
-- A bot keeps the role Member and is never deactivated, also against a pod of the previous release that would treat it
-- as a person: a deactivated bot would be shown and removed by nobody.
alter table memberships
    add constraint memberships_bot_is_member check (kind = 'person' or (role = 'member' and status <> 'deactivated'));

-- Members without the role Admin may manage bots too (specification 3.3).
alter table spaces add column members_may_manage_bots boolean not null default false;

create table bots (
    space_id    uuid        not null,
    member_id   uuid        not null,
    description text        not null default '',
    -- The ETag of what the form of a bot saves: its name and description.
    version     integer     not null default 1,
    created_at  timestamptz not null default now(),
    primary key (space_id, member_id),
    foreign key (space_id, member_id) references memberships (space_id, id) on delete cascade
);

-- A token lets a script act as its bot. Only the hash of the secret is stored. last_used_at is rounded down to the
-- hour, so that a busy bot writes its row at most once an hour. A revoked token stays as a row; it is shown to
-- nobody and accepted by nothing.
create table api_tokens (
    space_id     uuid        not null,
    id           uuid        not null,
    member_id    uuid        not null,
    name         text        not null,
    token_hash   bytea       not null unique,
    scopes       text[]      not null,
    created_at   timestamptz not null default now(),
    expires_at   timestamptz,
    revoked_at   timestamptz,
    last_used_at timestamptz,
    primary key (space_id, id),
    foreign key (space_id, member_id) references bots (space_id, member_id) on delete cascade
);

create index api_tokens_member_idx on api_tokens (space_id, member_id, created_at desc);

alter table bots enable row level security;
alter table api_tokens enable row level security;

create policy bots_select on bots for select
    using (space_id = nacho_space());
create policy bots_insert on bots for insert
    with check (space_id = nacho_space());
create policy bots_update on bots for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy api_tokens_select on api_tokens for select
    using (space_id = nacho_space());
create policy api_tokens_insert on api_tokens for insert
    with check (space_id = nacho_space());
create policy api_tokens_update on api_tokens for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

-- Who acts with the token a request presents, before anybody knows its Space: the token with its bot and its
-- scopes, if the token is neither revoked nor expired, its bot not removed and its Space not deleted. Like the
-- tasks of 00002, it runs with the privileges of its owner; it shows a token only to whoever presents its secret.
-- +goose StatementBegin
create function nacho_bot_of_token(presented bytea)
    returns setof api_tokens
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

revoke all on function nacho_bot_of_token(bytea) from public;
grant execute on function nacho_bot_of_token(bytea) to nacho_app;

grant select, insert, update on bots to nacho_app;
grant select, insert, update on api_tokens to nacho_app;

-- +goose Down
drop function nacho_bot_of_token(bytea);
drop table api_tokens;
drop table bots;
alter table spaces drop column members_may_manage_bots;
alter table memberships drop constraint memberships_bot_is_member;
alter table memberships drop constraint memberships_bot_without_account;
alter table memberships drop column kind;
