-- +goose Up

-- Ein Account, dessen Löschung begonnen hat (Spezifikation 3.1, 5.3). Er meldet sich nicht mehr an und zählt
-- nirgends mehr als Owner. Der Job account_delete entfernt ihn bei Keycloak, nimmt ihn aus jedem Space und löscht
-- zuletzt die Zeile.
alter table accounts add column deleted_at timestamptz;

-- Die letzte Stufe der Löschung: die Zeile eines Accounts, dessen Löschung begonnen hat und dem keine
-- Mitgliedschaft mehr gehört. Mit ihr gehen Sessions, Push-Anmeldungen und Avatar (on delete cascade), und kein
-- Space nennt ihn mehr als den, der ihn angelegt hat. Sonst darf nacho_app keinen Account löschen.
-- +goose StatementBegin
create function nacho_delete_account(account uuid) returns boolean
    language sql volatile security definer
    set search_path = public, pg_temp
    as $$
        with gone as (
            delete from accounts a
            where a.id = account
              and a.deleted_at is not null
              and not exists (select 1 from memberships m where m.account_id = a.id)
            returning a.id
        )
        select exists (select 1 from gone)
    $$;
-- +goose StatementEnd

revoke all on function nacho_delete_account(uuid) from public;
grant execute on function nacho_delete_account(uuid) to nacho_app;

-- +goose Down
drop function nacho_delete_account(uuid);
alter table accounts drop column deleted_at;
