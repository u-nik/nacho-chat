-- +goose Up

-- The links below the header of a conversation (specification 3.33): an address with a title and, if somebody chose one,
-- an emoji, in the order its members give them. position is the place in that order, counted from 0; it moves without a
-- new version, since version counts what a form saves (If-Match). A link goes with its conversation. Whoever added it
-- may have left since: the membership stays.
--
-- The references are in the order in which transactions lock those tables: creating them locks each against writing.
create table conversation_links (
    space_id        uuid        not null references spaces (id) on delete cascade,
    id              uuid        not null,
    conversation_id uuid        not null,
    title           text        not null,
    url             text        not null,
    emoji           text        not null default '',
    position        integer     not null,
    version         integer     not null default 1,
    created_by      uuid        not null,
    created_at      timestamptz not null default now(),
    primary key (space_id, id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete cascade,
    foreign key (space_id, created_by) references memberships (space_id, id)
);

-- The row below a header, and what goes with a conversation.
create index conversation_links_conversation_idx on conversation_links (space_id, conversation_id, position);

alter table conversation_links enable row level security;

create policy conversation_links_select on conversation_links for select
    using (space_id = nacho_space());
create policy conversation_links_insert on conversation_links for insert
    with check (space_id = nacho_space());
create policy conversation_links_update on conversation_links for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy conversation_links_delete on conversation_links for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on conversation_links to nacho_app;

-- +goose Down
drop table conversation_links;
