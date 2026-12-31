-- +goose Up

-- Whether people may send messages that delete themselves (specification 3.7): off until an owner allows it. A column of
-- its own migration, so that this one never holds spaces and messages at once.
alter table spaces add column self_deleting_messages boolean not null default false;

-- +goose Down
alter table spaces drop column self_deleting_messages;
