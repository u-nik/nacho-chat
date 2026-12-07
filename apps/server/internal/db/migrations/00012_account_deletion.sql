-- +goose Up

-- An account whose deletion has begun (specification 3.1, 5.3). It no longer signs in and no longer counts
-- anywhere as Owner. The job account_delete removes it from Keycloak, takes it out of every Space and deletes
-- the row last.
alter table accounts add column deleted_at timestamptz;

-- The last stage of the deletion: the row of an account whose deletion has begun and which no longer has any
-- membership. Sessions, push subscriptions and avatar go with it (on delete cascade), and no Space names it as
-- its creator any more. Apart from this, nacho_app may not delete any account.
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
