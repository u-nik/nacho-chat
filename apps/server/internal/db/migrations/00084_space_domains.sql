-- +goose Up

-- A domain whose addresses may join a Space without an invitation (specification 3.34). domain is the name as the DNS
-- knows it, in lower case and Punycode; display is the same name as people read it, and equal to domain where it is
-- plain ASCII: an address may carry either. Both have the collation of accounts.email (00013), without which no index
-- would answer the comparison with the domain of an address. value is what the owners put into the DNS as a TXT record to prove the
-- domain, made for this Space and this row; it is no secret, everybody can read the DNS.
--
-- state: pending until the record was found for the first time; proven from then on, and only then does the domain let
-- anybody in; lapsed once the record had been missing for seven days, until it is proven again. missing_since is when a
-- check of a proven domain first found no record, empty again as soon as one does. next_check_at is when worker checks
-- a proven domain next; the others are only checked when an owner asks for it.
create table space_domains (
    space_id      uuid        not null references spaces (id) on delete cascade,
    id            uuid        not null,
    domain        text        collate "pg_c_utf8" not null,
    display       text        collate "pg_c_utf8" not null,
    value         text        not null,
    state         text        not null default 'pending' check (state in ('pending', 'proven', 'lapsed')),
    proven_at     timestamptz,
    last_seen_at  timestamptz,
    missing_since timestamptz,
    next_check_at timestamptz,
    created_at    timestamptz not null default now(),
    primary key (space_id, id),
    unique (space_id, domain),
    check ((state = 'pending') = (proven_at is null)),
    check ((proven_at is null) = (last_seen_at is null)),
    check ((state = 'proven') = (next_check_at is not null))
);

-- Several Spaces may prove the same domain. An account looks for its own, by either spelling.
create index space_domains_domain_idx on space_domains (domain) where state = 'proven';
create index space_domains_display_idx on space_domains (display) where state = 'proven';
create index space_domains_next_check_idx on space_domains (next_check_at) where next_check_at is not null;

alter table space_domains enable row level security;

create policy space_domains_select on space_domains for select
    using (space_id = nacho_space());
create policy space_domains_insert on space_domains for insert
    with check (space_id = nacho_space());
create policy space_domains_update on space_domains for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy space_domains_delete on space_domains for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on space_domains to nacho_app;

-- The domain of an address, as space_domains is compared with it. Only ASCII letters change their case, whatever the
-- collation of the database: a letter that merely turns into an ASCII one in lower case, such as the Kelvin sign, does
-- not make an address one of another domain. An empty address has no domain.
-- +goose StatementBegin
create function nacho_address_domain(address text) returns text
    language sql immutable parallel safe
    as $$ select lower(substring(address from '[^@]+$') collate "C") $$;
-- +goose StatementEnd

-- The Spaces that the domain of the account's own address opens to it: the account of the transaction and nobody else's,
-- so there is no address to ask about. A Space is among them while the domain is proven there, the Space is not deleted
-- and the account never belonged to it: whoever was removed, left, is deactivated or is a guest has a membership, and
-- this door is not theirs. An address stands in accounts only once it is confirmed; the condition says so again. It
-- returns what the offer shows, and the domain, for the audit log.
-- +goose StatementBegin
create function nacho_joinable_spaces()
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

-- The picture of such a Space, for whoever nacho_joinable_spaces offers it to.
-- +goose StatementBegin
create function nacho_joinable_space_icon(wanted uuid) returns table (id uuid, media_type text, data bytea)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select c.id, c.media_type, c.data
        from space_icons c
        where c.space_id = wanted
          and exists (select 1 from nacho_joinable_spaces() j where j.space_id = wanted)
    $$;
-- +goose StatementEnd

-- Proven domains whose next check is due, across all Spaces that are not deleted: worker looks each up and notes what it
-- found in a transaction of its Space. Returns IDs only.
-- +goose StatementBegin
create function nacho_space_domains_due(max_rows integer) returns table (space_id uuid, domain_id uuid)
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

revoke all on function nacho_joinable_spaces() from public;
revoke all on function nacho_joinable_space_icon(uuid) from public;
revoke all on function nacho_space_domains_due(integer) from public;
grant execute on function nacho_joinable_spaces() to nacho_app;
grant execute on function nacho_joinable_space_icon(uuid) to nacho_app;
grant execute on function nacho_space_domains_due(integer) to nacho_app;

-- +goose Down
drop function nacho_space_domains_due(integer);
drop function nacho_joinable_space_icon(uuid);
drop function nacho_joinable_spaces();
drop function nacho_address_domain(text);
drop table space_domains;
