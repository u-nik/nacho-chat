-- +goose Up

-- What a member has begun to write and not sent (specification 3.7): one draft per conversation, and one per thread in
-- it (thread_root_id), for its author alone, on every device. text is what stands in the composer, with the names of
-- whom it mentions; mentions says where in it these names stand and whom they mean, so that another device puts them
-- there as the first one had them. file_count is how many files wait on the device the draft was last saved from: they
-- never leave it. changed_at is when the text was changed there, not when it arrived: the later change wins. version
-- names this state of the draft; every change gives it a new one, and a draft begun anew never has one of before.
--
-- The references are in the order in which transactions lock those tables: creating them locks each against writing.
create table drafts (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    member_id       uuid        not null,
    conversation_id uuid        not null,
    thread_root_id  uuid,
    text            text        not null,
    mentions        jsonb       not null default '[]',
    file_count      integer     not null default 0,
    version         uuid        not null,
    changed_at      timestamptz not null,
    primary key (space_id, id),
    unique nulls not distinct (space_id, conversation_id, member_id, thread_root_id),
    foreign key (space_id, thread_root_id) references messages (space_id, id) on delete cascade,
    -- Leaving the conversation or being removed from it takes the draft along, whichever way it goes.
    foreign key (space_id, conversation_id, member_id)
        references conversation_members (space_id, conversation_id, member_id) on delete cascade
);

-- The member's list, and how many they have.
create index drafts_member_idx on drafts (space_id, member_id, id);
create index drafts_thread_root_idx on drafts (space_id, thread_root_id) where thread_root_id is not null;

alter table drafts enable row level security;

create policy drafts_select on drafts for select
    using (space_id = nacho_space());
create policy drafts_insert on drafts for insert
    with check (space_id = nacho_space());
create policy drafts_update on drafts for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy drafts_delete on drafts for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on drafts to nacho_app;

-- +goose Down
drop table drafts;
