-- +goose Up

-- The messages of the Space of the transaction whose words match a search, the newest first: at most max_rows of
-- them, all older than before_id (specification 5.11). It exists because row-level security keeps the application from
-- the index on message_search: the operator @@ is not leakproof, so PostgreSQL checks the policy on every row of the
-- Space before it compares a word, and reads the whole Space for a word that hardly occurs. This function runs with
-- the rights of its owner, to whom the policies do not apply, and keeps to the Space by itself: it takes it from the
-- transaction alone, never from whoever calls, and without one it returns nothing.
--
-- It returns IDs only, and also those of conversations the searching member does not belong to: they are candidates,
-- and the query that reads the messages decides, under row-level security, which of them the member may see.
--
-- PostgreSQL chooses between the index of the words, for a rare word, and the primary key from the newest message
-- backwards, for a common one, of which it then reads no more than it takes to fill max_rows. It can do so only if it
-- plans with the words at hand: hence force_custom_plan, and PL/pgSQL, because a function in SQL is planned without its
-- arguments before PostgreSQL 18.
-- +goose StatementBegin
create function nacho_search_candidates(words tsquery, before_id uuid, max_rows integer) returns setof uuid
    language plpgsql stable security definer
    set search_path = public, pg_temp
    set plan_cache_mode = force_custom_plan
    as $$
begin
    return query
        select x.message_id
        from message_search x
        where x.space_id = nacho_space()
          and x.search @@ words
          and x.message_id < before_id
        order by x.message_id desc
        limit max_rows;
end
$$;
-- +goose StatementEnd

revoke all on function nacho_search_candidates(tsquery, uuid, integer) from public;
grant execute on function nacho_search_candidates(tsquery, uuid, integer) to nacho_app;

-- +goose Down
drop function nacho_search_candidates(tsquery, uuid, integer);
