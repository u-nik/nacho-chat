-- +goose Up

-- One reaction per emoji, whatever its spelling (specification 3.9). The key is the emoji without variation
-- selectors: "❤" and "❤️" are the same reaction. The application computes it the same way (validate.EmojiKey);
-- this function serves the rows that carry no key yet.
-- +goose StatementBegin
create function nacho_emoji_key(emoji text) returns text
    language sql immutable parallel safe
    as $$ select translate(emoji, U&'\FE0E\FE0F', '') $$;
-- +goose StatementEnd

-- Expand: the column comes without a value. What existed before this migration and what a pod of the previous
-- release stores during the rollout carries none; a job fills it in and merges what two spellings had kept
-- apart (migrations stay short). The next release makes the column required and moves the primary key to it.
-- The index only holds what is still pending and is empty afterwards.
alter table reactions add column emoji_key text;
create index reactions_unkeyed_idx on reactions (space_id, message_id) where emoji_key is null;

-- The job gives a row its key and the spelling its emoji is shown with; nothing else changes a reaction.
create policy reactions_update on reactions for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
grant update (emoji, emoji_key) on reactions to nacho_app;

-- Spaces with reactions that carry no key yet; worker then fills them in per Space.
-- +goose StatementBegin
create function nacho_spaces_with_unkeyed_reactions(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from reactions where emoji_key is null limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_spaces_with_unkeyed_reactions(integer) from public;
grant execute on function nacho_spaces_with_unkeyed_reactions(integer) to nacho_app;

-- The skin tone in which the account wants emoji that have one (specification 3.9). A constant default
-- rewrites no rows.
alter table accounts add column emoji_skin_tone text not null default 'none'
    check (emoji_skin_tone in ('none', 'light', 'medium-light', 'medium', 'medium-dark', 'dark'));

-- +goose Down
alter table accounts drop column emoji_skin_tone;
drop function nacho_spaces_with_unkeyed_reactions(integer);
revoke update (emoji, emoji_key) on reactions from nacho_app;
drop policy reactions_update on reactions;
drop index reactions_unkeyed_idx;
alter table reactions drop column emoji_key;
drop function nacho_emoji_key(text);
