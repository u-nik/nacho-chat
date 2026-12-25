-- +goose Up

-- The clocks an account goes by (docs/specification.md 3.1): the IANA name of a time zone, empty until a client has
-- set it, and whether the person has chosen it. While they have not, the client keeps it at the one of the browser.
alter table accounts add column time_zone text not null default '';
alter table accounts add column time_zone_chosen boolean not null default false;

-- When the notifications of the account are paused (3.14): the pause that is running, the working hours, and what the
-- person said by hand about either. One function reads it (internal/quiet), always as a whole; an empty object is an
-- account that has set nothing.
alter table accounts add column quiet jsonb not null default '{}';
alter table accounts add constraint accounts_quiet_check check (jsonb_typeof(quiet) = 'object');

-- +goose Down
alter table accounts drop column quiet;
alter table accounts drop column time_zone_chosen;
alter table accounts drop column time_zone;
