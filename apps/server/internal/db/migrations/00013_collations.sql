-- +goose Up

-- Die Reihenfolge von Namen (Spezifikation 5.6): ICU mit den Regeln für alle Sprachen ("und"), Ziffern als Zahl
-- ("kn"), wie der Web-Client sortiert. Ein Umlaut steht bei seinem Grundbuchstaben, "kanal-2" vor "kanal-10".
-- Die Datenbank behält ihre Sortierfolge; die Abfragen nennen diese nur beim Ordnen und Blättern, und kein Index
-- hängt an ihr. Eine neue Version von ICU verschiebt deshalb höchstens die Reihenfolge, nie einen Index.
create collation name_order (provider = icu, locale = 'und-u-kn');

-- E-Mail-Adressen vergleicht die Anwendung ohne Rücksicht auf Groß- und Kleinschreibung. Mit der Sortierfolge der
-- Datenbank (bei CloudNativePG "C") faltet lower() nur ASCII; pg_c_utf8 faltet alle Buchstaben und ordnet wie C nach
-- Codepunkten. Die Indizes auf lower(email) entstehen dabei neu, die Regel für Einladungen muss dafür kurz weichen.
drop policy invitations_select on invitations;
alter table accounts alter column email type text collate "pg_c_utf8";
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
