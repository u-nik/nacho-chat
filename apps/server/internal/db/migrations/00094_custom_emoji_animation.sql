-- +goose Up

-- The emoji of a Space that moves (specification 3.28): a GIF of its frames the server wrote itself, next to the still
-- picture, which every emoji has. Null for an emoji that stands still, as every one before this, and for one that a pod
-- of the previous release adds. Lists and messages ask only whether there is one; its bytes are read by its own route
-- and by the export of the Space.
alter table custom_emoji add column animation bytea;

-- +goose Down
alter table custom_emoji drop column animation;
