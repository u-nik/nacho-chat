-- +goose Up

-- Pinned messages (specification 3.18): a message or a reply of a conversation that its members keep one click
-- away, with who pinned it and when. A message is pinned at most once. The pin goes with its message and its
-- conversation; deleting a message removes its pin in the same transaction. Pods of the previous release know no
-- pins: a message one of them deletes keeps its row until its conversation goes, and what reads pins leaves out
-- those of deleted messages.
create table pinned_messages (
    space_id        uuid        not null references spaces (id) on delete cascade,
    conversation_id uuid        not null,
    message_id      uuid        not null,
    pinned_by       uuid        not null,
    pinned_at       timestamptz not null default now(),
    primary key (space_id, message_id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade,
    foreign key (space_id, pinned_by) references memberships (space_id, id)
);

-- The list of a conversation goes by the newest pin first; counting and the export read the same way.
create index pinned_messages_conversation_idx
    on pinned_messages (space_id, conversation_id, pinned_at desc, message_id desc);

alter table pinned_messages enable row level security;

create policy pinned_messages_select on pinned_messages for select
    using (space_id = nacho_space());
create policy pinned_messages_insert on pinned_messages for insert
    with check (space_id = nacho_space());
create policy pinned_messages_delete on pinned_messages for delete
    using (space_id = nacho_space());

grant select, insert, delete on pinned_messages to nacho_app;

-- +goose Down
drop table pinned_messages;
