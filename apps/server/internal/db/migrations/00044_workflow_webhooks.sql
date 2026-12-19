-- +goose Up

-- A workflow that starts from a webhook (specification 3.25): the address belongs to an activation,
-- https://<app>/hooks/workflows/<activation ID>/<secret>. The database keeps only the SHA-256 of the secret, and when
-- the activation last got a new address. An activation switched on while the trigger was another has none until
-- "New address" gives it one.
alter table workflow_channels add column secret_hash bytea;
alter table workflow_channels add column reissued_at timestamptz;

-- The lookup of an address names the activation by its ID alone, before anybody knows its Space; the primary key
-- begins with space_id. Only an activation with an address is looked up.
create index workflow_channels_hook_idx on workflow_channels (id) where secret_hash is not null;

-- Only the address changes: secret_hash and reissued_at. Everything else of an activation stays as it was created.
create policy workflow_channels_update on workflow_channels for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant update (secret_hash, reissued_at) on workflow_channels to nacho_app;

-- The activation an address names, before anybody knows its Space: if it has an address, its channel is not deleted
-- and its Space is not deleted. The caller compares the hash of the secret it was given with the one returned, in
-- constant time, and checks everything else in the Space. Like nacho_incoming_webhook, it runs with the privileges of
-- its owner.
-- +goose StatementBegin
create function nacho_workflow_hook(activation uuid)
    returns setof workflow_channels
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select wc.*
        from workflow_channels wc
        join conversations c on c.space_id = wc.space_id and c.id = wc.conversation_id
        join spaces s on s.id = wc.space_id
        where wc.id = activation
          and wc.secret_hash is not null
          and c.deleted_at is null
          and s.deleted_at is null
    $$;
-- +goose StatementEnd

revoke all on function nacho_workflow_hook(uuid) from public;
grant execute on function nacho_workflow_hook(uuid) to nacho_app;

-- +goose Down
drop function nacho_workflow_hook(uuid);
revoke update (secret_hash, reissued_at) on workflow_channels from nacho_app;
drop policy workflow_channels_update on workflow_channels;
drop index workflow_channels_hook_idx;
alter table workflow_channels drop column reissued_at;
alter table workflow_channels drop column secret_hash;
