-- +goose Up

-- The order of names (specification 5.6): ICU with the rules for all languages ("und"), digits as numbers
-- ("kn"), the way the web client sorts. An umlaut sorts with its base letter, "kanal-2" before "kanal-10".
-- The database keeps its collation; the queries name this one only when ordering and paging, and no index
-- depends on it. A new version of ICU therefore shifts at most the order, never an index.
create collation name_order (provider = icu, locale = 'und-u-kn');

-- The application compares email addresses case-insensitively. With the collation of the database ("C" with
-- CloudNativePG), lower() only folds ASCII; pg_c_utf8 folds all letters and orders by code points like C.
-- The indexes on lower(email) are rebuilt in the process; the policy for invitations has to give way briefly
-- for that.
drop policy invitations_select on invitations;
alter table accounts alter column email type text collate "pg_c_utf8";
-- Open invitations to addresses that differ only in case beyond ASCII ("JÖRG@…", "jörg@…") were two until
-- now and collapse into one. The newest one stays, as when inviting again; the others count as revoked.
-- Otherwise the index would stop the migration.
update invitations older
set revoked_at = now()
where older.kind = 'email'
  and older.revoked_at is null
  and older.uses = 0
  and exists (select 1
              from invitations newer
              where newer.space_id = older.space_id
                and newer.kind = 'email'
                and newer.revoked_at is null
                and newer.uses = 0
                and lower(newer.email collate "pg_c_utf8") = lower(older.email collate "pg_c_utf8")
                and (newer.created_at, newer.id) > (older.created_at, older.id));
alter table invitations alter column email type text collate "pg_c_utf8";
create policy invitations_select on invitations for select
    using (space_id = nacho_space()
        or token_hash = nacho_invitation_token()
        or (kind = 'email' and lower(email) = (select lower(a.email) from accounts a where a.id = nacho_account())));

-- +goose Down
drop policy invitations_select on invitations;
alter table accounts alter column email type text collate "default";
alter table invitations alter column email type text collate "default";
create policy invitations_select on invitations for select
    using (space_id = nacho_space()
        or token_hash = nacho_invitation_token()
        or (kind = 'email' and lower(email) = (select lower(a.email) from accounts a where a.id = nacho_account())));
drop collation name_order;
