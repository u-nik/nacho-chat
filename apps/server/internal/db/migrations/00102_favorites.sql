-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00018. The migration changes conversation_members and then sidebar_sections,
-- and an access request to the previous release holds sidebar_sections while it waits for conversation_members: in one
-- transaction the migration would wait for that request while holding what it waits for, and PostgreSQL would abort one
-- of the two. Every statement can therefore run again: a pod that dies halfway leaves no version behind, and the next
-- one starts from the top.

-- +goose Up

-- Whether the member marked the conversation as a favorite (specification 3.24): a part of belonging to it, like the
-- notification level, so the star goes with whoever leaves a channel. A pod of the previous release does not name it.
alter table conversation_members add column if not exists favorite boolean not null default false;

-- The sidebar stores whether its section "Favorites" is collapsed like the other two. Every row there is satisfies the
-- wider check: `not valid` spares the scan under the lock, and every row written from now on is checked.
alter table sidebar_sections
    drop constraint if exists sidebar_sections_section_check,
    add constraint sidebar_sections_section_check check (section in ('favorites', 'channels', 'directs')) not valid;

-- +goose Down
delete from sidebar_sections where section = 'favorites';
alter table sidebar_sections
    drop constraint if exists sidebar_sections_section_check,
    add constraint sidebar_sections_section_check check (section in ('channels', 'directs')) not valid;
alter table conversation_members drop column if exists favorite;
