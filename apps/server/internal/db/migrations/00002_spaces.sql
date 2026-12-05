-- +goose Up

-- Profil des Accounts. name bleibt leer, bis die Person ihn beim ersten Login angibt; version zählt jede
-- Änderung und ist das ETag des Profils.
alter table accounts
    add column name    text    not null default '',
    add column locale  text    not null default 'auto' check (locale in ('auto', 'de', 'en')),
    add column version integer not null default 1;

-- Über welchen Identity Provider die Anmeldung lief und zu welcher Sitzung bei Keycloak die Session gehört.
-- Über keycloak_session_id beendet Keycloak sie von sich aus (Rückkanal).
alter table sessions
    add column identity_provider   text not null default '',
    add column keycloak_session_id text not null default '';

create index sessions_keycloak_session_id_idx on sessions (keycloak_session_id) where keycloak_session_id <> '';

-- Wer in der laufenden Transaktion handelt und in welchem Space. Die Anwendung setzt beides zu Beginn jeder
-- Transaktion auf Mandantendaten (apps/server/internal/tenant); ohne Wert liefern die Regeln unten nichts.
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

-- Das Token einer Einladung, die jemand gerade vorlegt: Wer es kennt, darf die Einladung und ihren Space sehen.
-- +goose StatementBegin
create function nacho_invitation_token() returns bytea
    language sql stable
    as $$ select decode(nullif(current_setting('nacho.invitation_token', true), ''), 'hex') $$;
-- +goose StatementEnd

-- Ein Mandant. Die Einstellungen stehen als Spalten, version ist das ETag. deleted_at und purge_at sind
-- gesetzt, solange der Space gelöscht, aber noch wiederherstellbar ist.
create table spaces (
    id                          uuid primary key,
    slug                        text        not null unique,
    name                        text        not null,
    icon                        text        not null default '',
    plan                        text        not null default 'free',
    -- Die Organisation in Keycloak, sobald ein Space die Anmeldung über seinen eigenen IdP verlangt (5.3).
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

-- Ein Account in einem Space. id ist die Mitglieds-ID, auf die alles andere im Space verweist. Entfernte
-- Mitglieder bleiben als Zeile stehen, damit ihre Nachrichten einen Verfasser behalten; account_id wird leer,
-- wenn der Account gelöscht ist.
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

-- Einladung per E-Mail (einmal gültig, an die Adresse gebunden) oder als Link (mehrfach nutzbar). Vom Token
-- steht nur der Hash hier.
create table invitations (
    space_id   uuid        not null references spaces (id) on delete cascade,
    id         uuid        not null,
    kind       text        not null check (kind in ('email', 'link')),
    email      text,
    token_hash bytea       not null unique,
    created_by uuid        not null,
    -- Der Name der einladenden Person zum Zeitpunkt der Einladung: Wer eingeladen ist, sieht die Mitglieder
    -- des Space noch nicht.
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

-- Je Space und Adresse höchstens eine offene Einladung; wer erneut einlädt, erneuert sie.
create unique index invitations_open_email_key on invitations (space_id, lower(email))
    where kind = 'email' and revoked_at is null and uses = 0;
create index invitations_email_idx on invitations (lower(email)) where kind = 'email';

-- Wer hat wann was geändert. Die Anwendung darf nur anfügen und lesen.
create table audit_events (
    space_id    uuid        not null references spaces (id) on delete cascade,
    id          uuid        not null,
    -- Mitglieds-ID; leer, wenn das System gehandelt hat.
    actor_id    uuid,
    action      text        not null,
    target_type text        not null default '',
    target_id   uuid,
    data        jsonb       not null default '{}',
    created_at  timestamptz not null default now(),
    primary key (space_id, id)
);

create index audit_events_space_created_idx on audit_events (space_id, created_at desc);

-- Row-Level Security: Jede Tabelle mit space_id zeigt nur Zeilen des Space der Transaktion. Darüber hinaus
-- sieht ein Account seine eigenen Mitgliedschaften und deren Spaces (Space-Switcher), die Einladungen, die an
-- seine Adresse gehen oder deren Token er vorlegt, und den Space einer solchen Einladung, solange sie offen ist.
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

-- Die dritte Bedingung ist bewusst nur die zweite Linie. Ob eine Einladung noch gilt, entscheidet die
-- Anwendung, die auch abgeschaltete Links und gelöschte Spaces kennt. Die Regel hier ist gröber und reicht nie
-- weiter: Sie zeigt den Space über keine Einladung, die abgelaufen, verbraucht oder zurückgezogen ist.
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
-- Endgültig entfernen lässt sich nur, was gelöscht ist und dessen Frist abgelaufen ist.
create policy spaces_delete on spaces for delete
    using (id = nacho_space() and purge_at <= now());

create policy audit_events_select on audit_events for select
    using (space_id = nacho_space());
create policy audit_events_insert on audit_events for insert
    with check (space_id = nacho_space());

-- Drei Aufgaben über alle Spaces hinweg, die keine Regel oben erlaubt. Die Funktionen laufen mit den Rechten
-- ihres Eigentümers und geben nur IDs und Zahlen heraus. Nach einem fremden Account lässt sich über sie nicht
-- fragen.

-- Spaces, deren Wiederherstellungsfrist abgelaufen ist; worker löscht sie danach einzeln.
-- +goose StatementBegin
create function nacho_spaces_due_for_purge(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select id from spaces where purge_at <= now() order by purge_at limit max_rows $$;
-- +goose StatementEnd

-- Wie viele Spaces der Account der Transaktion seit einem Zeitpunkt angelegt hat, auch gelöschte und solche,
-- die er verlassen hat: die Grundlage der Grenze je Tag. Die Regeln oben zeigen ihm diese Spaces nicht mehr.
-- +goose StatementBegin
create function nacho_spaces_created_since(since timestamptz) returns integer
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select count(*)::integer from spaces where created_by = nacho_account() and created_at > since $$;
-- +goose StatementEnd

-- Einladungen entfernen, die seit closed_before niemand mehr annehmen kann, weil sie abgelaufen oder
-- zurückgezogen sind; mit ihnen verschwindet die eingeladene Adresse. Gibt zurück, wie viele es waren.
-- Die Funktion sperrt keinen Space. Eine abgelaufene Einladung per E-Mail kann im selben Augenblick erneuert
-- werden: Zeilen, die jemand hält, übergeht sie deshalb, und was sie löscht, erfüllt die Bedingung auch
-- noch, nachdem sie die Zeile gesperrt hat.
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
