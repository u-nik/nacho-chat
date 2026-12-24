-- +goose Up

-- Whoever leaves a Space takes it out of their connections (LeaveAppConnections), in the order of the connections, as
-- their end does (nacho_end_connections): the two never wait for each other (#200). Locking a row before it is deleted
-- takes the right to change one and a policy that shows it. No row is ever changed.
create policy app_connection_spaces_lock on app_connection_spaces for update
    using (space_id = nacho_space() or account_id = nacho_account()) with check (false);

grant update (connection_id) on app_connection_spaces to nacho_app;

-- +goose Down
revoke update (connection_id) on app_connection_spaces from nacho_app;
drop policy app_connection_spaces_lock on app_connection_spaces;
