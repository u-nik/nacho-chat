-- +goose Up

-- The language in which the search of a Space reduces words to their stem (specification 5.11).
alter table spaces add column search_language text not null default 'de' check (search_language in ('de', 'en'));

-- The full-text search configuration for a search language. Index and query both use this function: a word
-- is only found by a query that reduces it to the same stem as the index.
-- +goose StatementBegin
create function nacho_search_config(language text) returns regconfig
    language sql immutable parallel safe
    as $$ select case language when 'en' then 'pg_catalog.english'::regconfig else 'pg_catalog.german'::regconfig end $$;
-- +goose StatementEnd

-- The search index: for each message that is not deleted, the words of its text and the names of its files,
-- in the search language of the Space. It sits next to the messages, not in their row: the message history
-- never reads it along, and it can be rebuilt from the messages at any time. The application writes it in
-- the transaction that stores or changes a message.
create table message_search (
    space_id   uuid     not null references spaces (id) on delete cascade,
    message_id uuid     not null,
    search     tsvector not null,
    primary key (space_id, message_id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);

create index message_search_idx on message_search using gin (search);

alter table message_search enable row level security;

create policy message_search_select on message_search for select
    using (space_id = nacho_space());
create policy message_search_insert on message_search for insert
    with check (space_id = nacho_space());
create policy message_search_update on message_search for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy message_search_delete on message_search for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on message_search to nacho_app;

-- Whether the message is in the search index. What existed before this migration and what a pod of the
-- previous release stores during the rollout is not in it yet: a job adds it later (migrations stay short).
-- The index only holds what is still pending and is empty afterwards.
alter table messages add column search_indexed boolean not null default false;
create index messages_unindexed_idx on messages (space_id) where not search_indexed and deleted_at is null;

-- Spaces with messages that are not in the search index yet; worker then adds them per Space.
-- +goose StatementBegin
create function nacho_spaces_to_index(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from messages where not search_indexed and deleted_at is null limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_spaces_to_index(integer) from public;
grant execute on function nacho_spaces_to_index(integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_to_index(integer);
drop index messages_unindexed_idx;
alter table messages drop column search_indexed;
drop table message_search;
drop function nacho_search_config(text);
alter table spaces drop column search_language;
