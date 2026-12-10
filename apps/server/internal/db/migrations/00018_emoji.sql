-- +goose NO TRANSACTION
-- Each statement commits on its own. The migration changes reactions and then accounts, and a request of the
-- previous release can hold accounts while it waits for reactions (a page of the history): in one transaction the
-- migration would wait for that request while holding what it waits for, and PostgreSQL would abort one of the two.
-- Every statement can therefore run again: a pod that dies halfway leaves no version behind, and the next one starts
-- from the top. What must not be seen half done is one block, which PostgreSQL runs as one implicit transaction.

-- +goose Up

-- One reaction per emoji, whatever its spelling (specification 3.9). The key is the emoji without variation
-- selectors: "❤" and "❤️" are the same reaction. The application computes it the same way (validate.EmojiKey);
-- this function serves the rows that carry no key yet.
-- +goose StatementBegin
create or replace function nacho_emoji_key(emoji text) returns text
    language sql immutable parallel safe
    as $$ select translate(emoji, U&'\FE0E\FE0F', '') $$;
-- +goose StatementEnd

-- Expand: the column comes without a value. What existed before this migration and what a pod of the previous
-- release stores during the rollout carries none; a job fills it in and merges what two spellings had kept
-- apart (migrations stay short). The next release makes the column required and moves the primary key to it.
-- No index marks what is still pending: at this point that is every row, and building it would hold up every
-- pod and every reaction for as long as the table is large. The job reads the table instead.
alter table reactions add column if not exists emoji_key text;

-- Merging gives a row its key and the spelling its emoji is shown with: the job does that, and whoever reacts
-- to a message that still carries rows without a key. Nothing else changes a reaction.
-- +goose StatementBegin
drop policy if exists reactions_update on reactions;
create policy reactions_update on reactions for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
grant update (emoji, emoji_key) on reactions to nacho_app;
-- +goose StatementEnd

-- Spaces with reactions that carry no key yet; worker then fills them in per Space. Without an index this
-- reads the whole table, which the job does once per run. It reads across all Spaces, so nobody may call it
-- before the revoke: one block.
-- +goose StatementBegin
create or replace function nacho_spaces_with_unkeyed_reactions(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from reactions where emoji_key is null limit max_rows $$;
revoke all on function nacho_spaces_with_unkeyed_reactions(integer) from public;
grant execute on function nacho_spaces_with_unkeyed_reactions(integer) to nacho_app;
-- +goose StatementEnd

-- The skin tone in which the account wants emoji that have one (specification 3.9). A constant default
-- rewrites no rows.
alter table accounts add column if not exists emoji_skin_tone text not null default 'none'
    check (emoji_skin_tone in ('none', 'light', 'medium_light', 'medium', 'medium_dark', 'dark'));

-- +goose Down
alter table accounts drop column if exists emoji_skin_tone;
drop function if exists nacho_spaces_with_unkeyed_reactions(integer);
-- The right to change emoji_key goes with the column.
revoke update (emoji) on reactions from nacho_app;
drop policy if exists reactions_update on reactions;
alter table reactions drop column if exists emoji_key;
drop function if exists nacho_emoji_key(text);
