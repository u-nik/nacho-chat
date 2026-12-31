-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00068: a scheduled message that is sent holds scheduled_messages while it
-- waits for messages, and in one transaction the migration would take the two the other way round. Every statement can
-- therefore run again: a pod that dies halfway leaves no version behind, and the next one starts from the top.

-- +goose Up

-- How a message stands out in the history (specification 3.7), null for a message like any other, and whether it asks
-- everybody in the conversation to confirm it. Both are chosen when it is sent, and only for a message of the history:
-- never for a reply. A pod of the previous release stores neither and shows neither.
alter table messages
    add column if not exists priority                  text,
    add column if not exists acknowledgement_requested boolean not null default false;

-- Every row there is satisfies the check: `not valid` spares the scan of the table under the lock, and every row written
-- from now on is checked.
alter table messages
    drop constraint if exists messages_priority_check,
    add constraint messages_priority_check check (
        priority in ('important', 'urgent')
        and (thread_root_id is null or (priority is null and not acknowledgement_requested))) not valid;

-- What a scheduled message is sent with.
alter table scheduled_messages
    add column if not exists priority                  text,
    add column if not exists acknowledgement_requested boolean not null default false;

alter table scheduled_messages
    drop constraint if exists scheduled_messages_priority_check,
    add constraint scheduled_messages_priority_check check (
        priority in ('important', 'urgent')
        and (thread_root_id is null or (priority is null and not acknowledgement_requested))) not valid;

-- Who has confirmed a message that asks for it, and when: at most one row per member and message. It says that the
-- member clicked, not what they have read. The row goes with its message, also when only the placeholder of the message
-- stays (below); it outlives the member's leaving the conversation or the Space.
--
-- The references are in the order in which transactions lock those tables, as in 00071.
-- +goose StatementBegin
create table if not exists message_acknowledgements (
    space_id        uuid        not null references spaces (id) on delete cascade,
    message_id      uuid        not null,
    member_id       uuid        not null,
    acknowledged_at timestamptz not null default now(),
    primary key (space_id, message_id, member_id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- What a person confirmed, for the access request, and the rows that name a member when the Space goes.
create index if not exists message_acknowledgements_member_idx
    on message_acknowledgements (space_id, member_id, acknowledged_at, message_id);

alter table message_acknowledgements enable row level security;

drop policy if exists message_acknowledgements_select on message_acknowledgements;
create policy message_acknowledgements_select on message_acknowledgements for select
    using (space_id = nacho_space());
drop policy if exists message_acknowledgements_insert on message_acknowledgements;
create policy message_acknowledgements_insert on message_acknowledgements for insert
    with check (space_id = nacho_space());
drop policy if exists message_acknowledgements_delete on message_acknowledgements;
create policy message_acknowledgements_delete on message_acknowledgements for delete
    using (space_id = nacho_space());

grant select, insert, delete on message_acknowledgements to nacho_app;
-- +goose StatementEnd

-- As in 00104: who confirmed a message goes in the statement that makes it a placeholder, whoever deletes it, a pod of
-- the previous release included.
-- +goose StatementBegin
create or replace function nacho_forget_message_acknowledgements() returns trigger
    language plpgsql
    set search_path = public, pg_temp
    as $$
begin
    delete from message_acknowledgements k where k.space_id = new.space_id and k.message_id = new.id;
    return null;
end $$;
-- +goose StatementEnd

create or replace trigger messages_forget_acknowledgements
    after update of deleted_at on messages
    for each row
    when (old.deleted_at is null and new.deleted_at is not null)
    execute function nacho_forget_message_acknowledgements();

-- +goose Down
drop trigger if exists messages_forget_acknowledgements on messages;
drop function if exists nacho_forget_message_acknowledgements();
drop table if exists message_acknowledgements;
alter table scheduled_messages
    drop column if exists acknowledgement_requested,
    drop column if exists priority;
alter table messages
    drop column if exists acknowledgement_requested,
    drop column if exists priority;
