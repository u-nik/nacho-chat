-- name: GetActiveMembership :one
select id, role, away
from memberships
where space_id = @space_id
  and account_id = @account_id
  and status = 'active';

-- name: GetMembershipOfAccount :one
-- Gesperrt wie LockMember: Zeilen, die auf das Mitglied verweisen, warten nicht darauf.
select id, role, status, away
from memberships
where space_id = @space_id
  and account_id = @account_id
for no key update;

-- name: CreateMembership :exec
insert into memberships (space_id, id, account_id, role, status)
values (@space_id, @id, @account_id, @role, 'active');

-- name: GetMember :one
select m.id, m.account_id, m.role, m.status, m.display_name, m.created_at,
       coalesce(a.name, '') as account_name, coalesce(a.email, '') as account_email, a.avatar_id
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = @id;

-- name: LockMember :one
-- Die Sperre lässt Zeilen zu, die auf das Mitglied verweisen: Wer gerade schreibt, wartet nicht auf sie.
-- Die ID eines Mitglieds ändert sich nie, und gelöscht wird die Zeile nur mit dem Space.
select id, account_id, role, status, display_name
from memberships
where space_id = @space_id
  and id = @id
for no key update;

-- name: ListMembers :many
-- Nach dem Namen, unter dem das Mitglied auftritt; after_name und after_id sind der letzte Eintrag der vorigen Seite.
-- Die Suche faltet Suchtext und Namen mit derselben Funktion und einer festen Sortierfolge. Mit der der
-- Datenbank (bei CloudNativePG "C") bliebe ein grosser Umlaut gross, und wer ihn klein tippt, suchte vergeblich.
-- Der Suchtext steht dort als sqlc.arg: Mit @search vor "collate" erzeugt sqlc eine kaputte Abfrage.
-- status, falls nicht leer, lässt nur Mitglieder mit diesem Status; outside, falls gesetzt, nur die, die dieser
-- Konversation nicht angehören.
select m.id, m.account_id, m.role, m.status, m.display_name, m.created_at,
       coalesce(a.name, '') as account_name, coalesce(a.email, '') as account_email, a.avatar_id,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.status in ('active', 'deactivated')
  and (@status::text = '' or m.status = @status::text)
  and (sqlc.narg(outside)::uuid is null
       or not exists (select 1 from conversation_members cm
                      where cm.space_id = m.space_id and cm.conversation_id = sqlc.narg(outside)::uuid and cm.member_id = m.id))
  and (@search::text = ''
       or position(lower(sqlc.arg(search)::text collate "pg_c_utf8") in lower(coalesce(nullif(m.display_name, ''), a.name, '') collate "pg_c_utf8")) > 0)
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: ListOwnMemberships :many
-- Wer der Account der Transaktion in seinen Spaces ist: aktive Mitgliedschaften in Spaces, die es noch gibt.
-- realtime liest daraus den Namen neben „tippt“ und ob sich das Mitglied abwesend gemeldet hat (5.8).
select m.space_id, m.id, m.away, coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from memberships m
join spaces s on s.id = m.space_id and s.deleted_at is null
join accounts a on a.id = m.account_id
where m.account_id = nacho_account()
  and m.status = 'active'
order by m.space_id
limit @max_rows;

-- name: SetMemberAway :execrows
update memberships
set away = @away
where space_id = @space_id
  and id = @id
  and away <> @away;

-- name: CountActiveOwners :one
-- Ein Owner, dessen Account gerade gelöscht wird, zählt nicht mehr: Er ist in wenigen Augenblicken weg.
select count(*)
from memberships m
where m.space_id = @space_id
  and m.role = 'owner'
  and m.status = 'active'
  and not exists (select 1 from accounts a where a.id = m.account_id and a.deleted_at is not null);

-- name: UpdateMembership :exec
update memberships
set role         = @role,
    status       = @status,
    display_name = @display_name,
    updated_at   = now()
where space_id = @space_id
  and id = @id;

-- name: ListOwnerAccounts :many
-- Die Owner eines Space mit ihrer Adresse: An sie geht, was unter gleichberechtigten Ownern auffallen muss.
-- Die Obergrenze kennt auch spaces.maxNoticeRecipients; wer sie erreicht, steht im Log.
select a.id, a.email, a.name, a.locale
from memberships m
join accounts a on a.id = m.account_id and a.deleted_at is null
where m.space_id = @space_id
  and m.role = 'owner'
  and m.status = 'active'
order by a.id
limit 100;

-- name: ListOwnOwnedSpaces :many
-- Die Spaces, die es noch gibt und deren aktiver Owner der Account der Transaktion ist: Wer einen Account löscht,
-- darf keinen davon ohne Owner zurücklassen (Spezifikation 3.1).
select s.id, s.slug, s.name
from memberships m
join spaces s on s.id = m.space_id and s.deleted_at is null
where m.account_id = nacho_account()
  and m.role = 'owner'
  and m.status = 'active'
order by lower(s.name collate name_order), s.id;

-- name: ListAllOwnMemberships :many
-- Jede Mitgliedschaft des Accounts der Transaktion, in jedem Zustand und auch in gelöschten Spaces: was das
-- Löschen des Accounts in jedem Space erledigen muss.
select space_id, id, status
from memberships
where account_id = nacho_account()
order by space_id, id;

-- name: AnonymizeMembership :exec
-- Der Account ist gelöscht. Die Zeile bleibt, damit was das Mitglied geschrieben hat, einen Verfasser behält,
-- aber ohne Bezug zum Account und ohne Namen: Als Verfasser steht „Gelöschter Nutzer“.
update memberships
set account_id   = null,
    role         = 'member',
    status       = 'removed',
    display_name = '',
    away         = false,
    updated_at   = now()
where space_id = @space_id
  and id = @id;
