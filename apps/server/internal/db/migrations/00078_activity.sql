-- +goose NO TRANSACTION
-- Each statement commits on its own, so that the migration never holds reactions and memberships at once: a request of
-- the previous release that holds one can wait for the other (as in 00018). Every statement can run again.

-- +goose Up

-- The activity of a member (specification 3.14) lists who reacted to their messages, the latest first. The reaction
-- therefore repeats the author of its message, which never changes, and an index serves the question (00079): from the
-- messages, it would have to look at every one the author ever wrote.
--
-- Expand: the column comes without a value. What existed before and what a pod of the previous release stores carries
-- none; the job reaction_keys fills in what is young enough to be listed.
alter table reactions add column if not exists message_author_id uuid;
grant update (message_author_id) on reactions to nacho_app;

-- Spaces with reactions the job still has to write: without a key as before (00018), and since now those of the last 30
-- days without the author of their message. One block: whoever may call it stays as it was. A pod of the previous
-- release that gets such a Space finds nothing to do there.
-- +goose StatementBegin
create or replace function nacho_spaces_with_unkeyed_reactions(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select distinct space_id from reactions
        where emoji_key is null
           or (message_author_id is null and created_at > now() - interval '30 days')
        limit max_rows
    $$;
-- +goose StatementEnd

-- Up to where the member has seen their activity, on all their devices; empty before the first visit.
alter table memberships add column if not exists activity_visited_at timestamptz;

-- +goose Down
alter table memberships drop column if exists activity_visited_at;
-- +goose StatementBegin
create or replace function nacho_spaces_with_unkeyed_reactions(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from reactions where emoji_key is null limit max_rows $$;
-- +goose StatementEnd
-- The right to change it goes with the column.
alter table reactions drop column if exists message_author_id;
