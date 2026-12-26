-- +goose Up

-- Whether the text of the message, or the one it forwards (00074), has a link that a preview could be fetched for
-- (specification 3.12, 3.20, 3.32): what the filter "has a link" asks, without looking at any text. The application
-- writes it together with the words, because only internal/linkpreview knows what counts as a link. Null for what was
-- in the index before this migration and for what a pod of the previous release stores during the rollout: search_sweep
-- adds it. Its index is 00088.
alter table message_search add column has_link boolean;

-- Spaces with messages that are not in the search index yet, or whose entry does not know about links yet; worker then
-- adds both per Space.
-- +goose StatementBegin
create or replace function nacho_spaces_to_index(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select space_id from messages where not search_indexed and deleted_at is null
        union
        select space_id from message_search where has_link is null
        limit max_rows
    $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
create or replace function nacho_spaces_to_index(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from messages where not search_indexed and deleted_at is null limit max_rows $$;
-- +goose StatementEnd
alter table message_search drop column has_link;
