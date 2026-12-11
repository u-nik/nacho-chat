-- +goose Up

-- Incoming webhooks (specification 3.23): an address that posts into one channel as one bot, with one HTTP call and no
-- client code. The address holds the secret; only its hash is stored. Reissuing replaces the secret and keeps the
-- webhook; revoking ends it for good, and the row stays, shown as revoked. created_by is whoever created it.
-- mention_channel says whether a message through it may address everybody at once (@channel, @here).
create table incoming_webhooks (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    conversation_id uuid        not null,
    member_id       uuid        not null,
    secret_hash     bytea       not null,
    mention_channel boolean     not null default false,
    created_by      uuid        not null,
    created_at      timestamptz not null default now(),
    reissued_at     timestamptz,
    revoked_at      timestamptz,
    primary key (space_id, id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references bots (space_id, member_id) on delete cascade,
    foreign key (space_id, created_by) references memberships (space_id, id)
);

create index incoming_webhooks_conversation_idx on incoming_webhooks (space_id, conversation_id, created_at desc);

alter table incoming_webhooks enable row level security;

create policy incoming_webhooks_select on incoming_webhooks for select
    using (space_id = nacho_space());
create policy incoming_webhooks_insert on incoming_webhooks for insert
    with check (space_id = nacho_space());
create policy incoming_webhooks_update on incoming_webhooks for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant select, insert, update on incoming_webhooks to nacho_app;

-- How a message posted through a webhook is labeled, next to its bot and never instead of it: a name, an emoji, or
-- both. Null for every other message, and for those of a pod of the previous release.
alter table messages add column label_name text;
alter table messages add column label_emoji text;

-- The webhook an address names, before anybody knows its Space: if it is not revoked, its bot not removed and still in
-- the channel, its channel not deleted and its Space not deleted. The caller compares the hash of the secret it was given with the one
-- returned, in constant time. Like nacho_bot_of_token, it runs with the privileges of its owner.
-- +goose StatementBegin
create function nacho_incoming_webhook(webhook uuid)
    returns setof incoming_webhooks
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select w.*
        from incoming_webhooks w
        join memberships m on m.space_id = w.space_id and m.id = w.member_id
        join conversations c on c.space_id = w.space_id and c.id = w.conversation_id
        join conversation_members cm on cm.space_id = w.space_id and cm.conversation_id = w.conversation_id
            and cm.member_id = w.member_id
        join spaces s on s.id = w.space_id
        where w.id = webhook
          and w.revoked_at is null
          and m.kind = 'bot'
          and m.status = 'active'
          and c.deleted_at is null
          and s.deleted_at is null
    $$;
-- +goose StatementEnd

revoke all on function nacho_incoming_webhook(uuid) from public;
grant execute on function nacho_incoming_webhook(uuid) to nacho_app;

-- +goose Down
drop function nacho_incoming_webhook(uuid);
alter table messages drop column label_emoji;
alter table messages drop column label_name;
drop table incoming_webhooks;
