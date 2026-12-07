-- +goose Up

-- Profile of the account. name stays empty until the person enters it at the first sign-in; version counts
-- every change and is the ETag of the profile.
alter table accounts
    add column name    text    not null default '',
    add column locale  text    not null default 'auto' check (locale in ('auto', 'de', 'en')),
    add column version integer not null default 1;

-- Which identity provider the sign-in went through and which Keycloak session the session belongs to.
-- Through keycloak_session_id, Keycloak ends it on its own initiative (back channel).
alter table sessions
    add column identity_provider   text not null default '',
    add column keycloak_session_id text not null default '';

create index sessions_keycloak_session_id_idx on sessions (keycloak_session_id) where keycloak_session_id <> '';

-- Who acts in the current transaction and in which Space. The application sets both at the start of every
-- transaction on tenant data (apps/server/internal/tenant); without a value the policies below return nothing.
-- +goose StatementBegin
create function nacho_space() returns uuid
    language sql stable
    as $$ select nullif(current_setting('nacho.space_id', true), '')::uuid $$;
-- +goose StatementEnd

-- +goose StatementBegin
create function nacho_account() returns uuid
    language sql stable
    as $$ select nullif(current_setting('nacho.account_id', true), '')::uuid $$;
-- +goose StatementEnd

-- The token of an invitation that someone is presenting right now: whoever knows it may see the invitation and
-- its Space.
-- +goose StatementBegin
create function nacho_invitation_token() returns bytea
    language sql stable
    as $$ select decode(nullif(current_setting('nacho.invitation_token', true), ''), 'hex') $$;
-- +goose StatementEnd

-- A tenant. The settings are columns, version is the ETag. deleted_at and purge_at are set while the Space
-- is deleted but can still be restored.
create table spaces (
    id                          uuid primary key,
    slug                        text        not null unique,
    name                        text        not null,
    icon                        text        not null default '',
    plan                        text        not null default 'free',
    -- The organization in Keycloak, once a Space requires sign-in through its own IdP (5.3).
    sso_organization            text,
    members_may_invite          boolean     not null default false,
    members_may_create_channels boolean     not null default true,
    members_may_mention_channel boolean     not null default true,
    invitation_links_enabled    boolean     not null default true,
    version                     integer     not null default 1,
    created_by                  uuid references accounts (id) on delete set null,
    created_at                  timestamptz not null default now(),
    updated_at                  timestamptz not null default now(),
    deleted_at                  timestamptz,
    purge_at                    timestamptz,
    check ((deleted_at is null) = (purge_at is null))
);

create index spaces_purge_at_idx on spaces (purge_at) where purge_at is not null;
create index spaces_created_by_idx on spaces (created_by, created_at);

-- An account in a Space. id is the member ID that everything else in the Space refers to. Removed members
-- stay as a row so that their messages keep an author; account_id becomes empty when the account is
-- deleted.
create table memberships (
    space_id     uuid        not null references spaces (id) on delete cascade,
    id           uuid        not null,
    account_id   uuid references accounts (id) on delete set null,
    role         text        not null check (role in ('owner', 'admin', 'member', 'guest')),
    status       text        not null check (status in ('active', 'deactivated', 'removed')),
    display_name text        not null default '',
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    primary key (space_id, id),
    unique (space_id, account_id)
);

create index memberships_account_id_idx on memberships (account_id);

-- Invitation by email (valid once, bound to the address) or as a link (usable several times). Only the hash
-- of the token is stored here.
create table invitations (
    space_id   uuid        not null references spaces (id) on delete cascade,
    id         uuid        not null,
    kind       text        not null check (kind in ('email', 'link')),
    email      text,
    token_hash bytea       not null unique,
    created_by uuid        not null,
    -- The name of the inviting person at the time of the invitation: whoever is invited cannot see the
    -- members of the Space yet.
    invited_by_name text   not null default '',
    expires_at timestamptz not null,
    max_uses   integer check (max_uses > 0),
    uses       integer     not null default 0,
    revoked_at timestamptz,
    created_at timestamptz not null default now(),
    primary key (space_id, id),
    foreign key (space_id, created_by) references memberships (space_id, id),
    check ((kind = 'email') = (email is not null))
);

-- At most one open invitation per Space and address; inviting again renews it.
create unique index invitations_open_email_key on invitations (space_id, lower(email))
    where kind = 'email' and revoked_at is null and uses = 0;
create index invitations_email_idx on invitations (lower(email)) where kind = 'email';

-- Who changed what and when. The application may only append and read.
create table audit_events (
    space_id    uuid        not null references spaces (id) on delete cascade,
    id          uuid        not null,
    -- Member ID; empty when the system acted.
    actor_id    uuid,
    action      text        not null,
    target_type text        not null default '',
    target_id   uuid,
    data        jsonb       not null default '{}',
    created_at  timestamptz not null default now(),
    primary key (space_id, id)
);

create index audit_events_space_created_idx on audit_events (space_id, created_at desc);

-- Row-Level Security: every table with space_id shows only rows of the transaction's Space. Beyond that, an
-- account sees its own memberships and their Spaces (Space switcher), the invitations that go to its address
-- or whose token it presents, and the Space of such an invitation while the invitation is open.
alter table spaces enable row level security;
alter table memberships enable row level security;
alter table invitations enable row level security;
alter table audit_events enable row level security;

create policy memberships_select on memberships for select
    using (space_id = nacho_space() or account_id = nacho_account());
create policy memberships_insert on memberships for insert
    with check (space_id = nacho_space());
create policy memberships_update on memberships for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

create policy invitations_select on invitations for select
    using (space_id = nacho_space()
        or token_hash = nacho_invitation_token()
        or (kind = 'email' and lower(email) = (select lower(a.email) from accounts a where a.id = nacho_account())));
create policy invitations_insert on invitations for insert
    with check (space_id = nacho_space());
create policy invitations_update on invitations for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

-- The third condition is deliberately only the second line of defense. Whether an invitation is still valid is
-- decided by the application, which also knows about disabled links and deleted Spaces. The policy here is
-- coarser and never reaches further: it shows the Space through no invitation that has expired, been used up or
-- been revoked.
create policy spaces_select on spaces for select
    using (id = nacho_space()
        or exists (select 1 from memberships m
                   where m.space_id = spaces.id and m.account_id = nacho_account() and m.status = 'active')
        or exists (select 1 from invitations i
                   where i.space_id = spaces.id and i.revoked_at is null and i.expires_at > now()
                     and (i.max_uses is null or i.uses < i.max_uses)));
create policy spaces_insert on spaces for insert
    with check (id = nacho_space());
create policy spaces_update on spaces for update
    using (id = nacho_space()) with check (id = nacho_space());
-- Only what is deleted and whose grace period has expired can be removed for good.
create policy spaces_delete on spaces for delete
    using (id = nacho_space() and purge_at <= now());

create policy audit_events_select on audit_events for select
    using (space_id = nacho_space());
create policy audit_events_insert on audit_events for insert
    with check (space_id = nacho_space());

-- Three tasks across all Spaces that no policy above allows. The functions run with the privileges of their
-- owner and only return IDs and counts. They cannot be used to ask about another person's account.

-- Spaces whose restore period has expired; worker then deletes them one by one.
-- +goose StatementBegin
create function nacho_spaces_due_for_purge(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select id from spaces where purge_at <= now() order by purge_at limit max_rows $$;
-- +goose StatementEnd

-- How many Spaces the account of the transaction has created since a point in time, including deleted ones and
-- those it has left: the basis of the daily limit. The policies above no longer show it these Spaces.
-- +goose StatementBegin
create function nacho_spaces_created_since(since timestamptz) returns integer
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select count(*)::integer from spaces where created_by = nacho_account() and created_at > since $$;
-- +goose StatementEnd

-- Removes invitations that nobody can accept since closed_before because they have expired or been revoked;
-- the invited address disappears with them. Returns how many there were.
-- The function locks no Space. An expired email invitation can be renewed at the same moment: the function
-- therefore skips rows that someone holds, and what it deletes still meets the condition after it has locked
-- the row.
-- +goose StatementBegin
create function nacho_remove_closed_invitations(closed_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with closed as (
            select space_id, id
            from invitations
            where expires_at < closed_before or revoked_at < closed_before
            limit max_rows
            for update skip locked),
        removed as (
            delete from invitations i
            using closed
            where i.space_id = closed.space_id and i.id = closed.id
              and (i.expires_at < closed_before or i.revoked_at < closed_before)
            returning 1)
        select count(*)::integer from removed
    $$;
-- +goose StatementEnd

revoke all on function nacho_spaces_due_for_purge(integer) from public;
revoke all on function nacho_spaces_created_since(timestamptz) from public;
revoke all on function nacho_remove_closed_invitations(timestamptz, integer) from public;
grant execute on function nacho_spaces_due_for_purge(integer) to nacho_app;
grant execute on function nacho_spaces_created_since(timestamptz) to nacho_app;
grant execute on function nacho_remove_closed_invitations(timestamptz, integer) to nacho_app;

grant select, insert, update, delete on spaces to nacho_app;
grant select, insert, update on memberships to nacho_app;
grant select, insert, update on invitations to nacho_app;
grant select, insert on audit_events to nacho_app;

-- +goose Down
drop function nacho_remove_closed_invitations(timestamptz, integer);
drop function nacho_spaces_created_since(timestamptz);
drop function nacho_spaces_due_for_purge(integer);
drop table audit_events;
drop table invitations;
drop table memberships;
drop table spaces;
drop function nacho_invitation_token();
drop function nacho_account();
drop function nacho_space();
drop index sessions_keycloak_session_id_idx;
alter table sessions drop column keycloak_session_id, drop column identity_provider;
alter table accounts drop column version, drop column locale, drop column name;
