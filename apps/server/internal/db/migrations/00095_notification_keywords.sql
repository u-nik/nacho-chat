-- +goose Up

-- The words a member wants to hear of in a Space (specification 3.14): keyword as they typed it, normalized as messages
-- are compared with it (its words in lower case, one space between them), position its place in their list. Only the
-- member sees them, owners included. They go with the membership: leaving the Space takes them away, deactivating keeps
-- them.
create table notification_keywords (
    space_id   uuid     not null references spaces (id) on delete cascade,
    member_id  uuid     not null,
    normalized text     not null,
    keyword    text     not null,
    position   smallint not null,
    primary key (space_id, member_id, normalized),
    foreign key (space_id, member_id) references memberships (space_id, id)
);

-- Who listens for a word of a message.
create index notification_keywords_normalized_idx on notification_keywords (space_id, normalized, member_id);

alter table notification_keywords enable row level security;

create policy notification_keywords_select on notification_keywords for select
    using (space_id = nacho_space());
create policy notification_keywords_insert on notification_keywords for insert
    with check (space_id = nacho_space());
create policy notification_keywords_delete on notification_keywords for delete
    using (space_id = nacho_space());

grant select, insert, delete on notification_keywords to nacho_app;

-- The word that made a message concern the member, as they typed it; only for the kind 'keyword'. A pod of the previous
-- release writes neither.
alter table notifications add column keyword text;

-- Every row there is satisfies the wider check: `not valid` spares the scan under the lock, and every row written from
-- now on is checked.
alter table notifications
    drop constraint notifications_kind_check,
    add constraint notifications_kind_check
        check (kind in ('direct', 'mention', 'thread', 'message', 'reminder', 'keyword')) not valid;

-- +goose Down
delete from notifications where kind = 'keyword';
alter table notifications
    drop constraint notifications_kind_check,
    add constraint notifications_kind_check check (kind in ('direct', 'mention', 'thread', 'message', 'reminder')) not valid;
alter table notifications drop column keyword;
drop table notification_keywords;
