-- +goose Up

-- Whether a session belongs to a platform admin (specification 3.17, 5.4). Keycloak says so in the ID token of the
-- sign-in and of every renewal that carries one; the session keeps it until the next one. A constant default
-- rewrites no rows, so the migration stays short.
alter table sessions add column platform_admin boolean not null default false;

-- +goose Down
alter table sessions drop column platform_admin;
