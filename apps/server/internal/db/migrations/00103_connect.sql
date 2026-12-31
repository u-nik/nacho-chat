-- +goose Up

-- The application's login may connect to the database by a right of its own. Until now it came in through PUBLIC, from
-- which CloudNativePG takes CONNECT in every database it creates from 1.31 on. The database belongs to the role that
-- migrates. Where it does not (an external PostgreSQL), PostgreSQL only warns, and the right is up to whoever set the
-- database up.
-- +goose StatementBegin
do $$
begin
    execute format('grant connect on database %I to nacho_app', current_database());
end $$;
-- +goose StatementEnd

-- +goose Down
-- The right stays: in such a database, the previous release needs it as well.
