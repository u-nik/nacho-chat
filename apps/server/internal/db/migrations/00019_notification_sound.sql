-- +goose Up

-- Whether an open page plays a sound when a notification it asked for is shown (specification 3.14, 5.6). Off by
-- default. A constant default rewrites no rows, so the migration stays short.
alter table accounts add column notify_sound boolean not null default false;

-- +goose Down
alter table accounts drop column notify_sound;
