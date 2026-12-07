-- +goose Up

-- Wie viele Dateien ein Mitglied in der letzten Stunde angemeldet hat, zählt jede Anmeldung (Spezifikation
-- 5.7). Ohne diesen Index läse die Zählung alle Dateien des Space.
create index files_uploader_idx on files (space_id, uploader_id, created_at);

-- +goose Down
drop index files_uploader_idx;
