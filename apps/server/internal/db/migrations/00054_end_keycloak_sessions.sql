-- +goose Up

-- The built-in sign-in, phase 5 (specification 5.3, #155): Keycloak is gone. Its sessions hold refresh tokens that only
-- it renewed, and nothing renews them any more: they end now, the desktop app's copies with them, and their sealed
-- tokens with them. Whoever was signed in signs in again, on Nacho's pages or through a provider. A session of Nacho's
-- own names its sign-in nacho:<uuid>, one that a provider follows <provider>:<sid>; Keycloak's are its UUID, or empty.
-- One that a pod of the previous release opens during the rollout ends at its first renewal (auth.Manager).
-- accounts.keycloak_id and sessions.platform_admin stay for this release, since pods of the previous one write them.
delete from sessions
where strpos(keycloak_session_id, ':') = 0;

-- +goose Down
-- The sessions are gone; there is nothing to bring back.
select 1;
