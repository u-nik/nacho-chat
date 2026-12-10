-- +goose Up

-- Link previews (specification 3.20). A Space can switch them off; a constant default rewrites no rows.
alter table spaces add column link_previews boolean not null default true;

-- The preview of one of the first three links of a message. position is the place of the link among
-- them, from 0; url is the link as the message has it. state: pending until worker has fetched it, then
-- ready (something to show) or empty (nothing to show), or removed by whoever wrote the message: the row
-- stays so that an edit does not bring the preview back. The texts and the picture are what the page
-- said about itself; image_key is the picture in object storage, under the prefix of the Space.
-- fetched_at is when the page was fetched; a preview that took over the result of another one keeps its
-- moment, so that a result is taken over for at most 24 hours after the fetch. claimed_by names the job
-- that fetches a waiting preview: a second job for the same message leaves it alone. The rows go with their
-- message; a picture whose row goes is noted in link_preview_images_removed first.
create table link_previews (
    space_id     uuid        not null references spaces (id) on delete cascade,
    message_id   uuid        not null,
    position     smallint    not null check (position between 0 and 2),
    url          text        not null check (octet_length(url) between 1 and 2000),
    state        text        not null default 'pending' check (state in ('pending', 'ready', 'empty', 'removed')),
    title        text        not null default '',
    description  text        not null default '',
    site_name    text        not null default '',
    image_key    text,
    image_width  integer,
    image_height integer,
    fetched_at   timestamptz,
    -- The job that fetches a waiting preview, and since when: one at a time, until it is done or gone.
    claimed_by   bigint,
    claimed_at   timestamptz,
    created_at   timestamptz not null default now(),
    primary key (space_id, message_id, position),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);

-- For taking over the result of an earlier fetch of the same address in the same Space.
create index link_previews_url_idx on link_previews (space_id, url, fetched_at) where state in ('ready', 'empty');
-- For the cleanup: whether a picture still belongs to a preview.
create index link_previews_image_idx on link_previews (space_id, image_key) where image_key is not null;

alter table link_previews enable row level security;

create policy link_previews_select on link_previews for select
    using (space_id = nacho_space());
create policy link_previews_insert on link_previews for insert
    with check (space_id = nacho_space());
create policy link_previews_update on link_previews for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy link_previews_delete on link_previews for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on link_previews to nacho_app;

-- How many pages worker has fetched for a Space in the current minute (at most 60). One row per Space,
-- counted up in a single statement, so that two jobs at the same time do not both see room.
create table link_preview_budgets (
    space_id     uuid        primary key references spaces (id) on delete cascade,
    window_start timestamptz not null,
    used         integer     not null
);

alter table link_preview_budgets enable row level security;

create policy link_preview_budgets_select on link_preview_budgets for select
    using (space_id = nacho_space());
create policy link_preview_budgets_insert on link_preview_budgets for insert
    with check (space_id = nacho_space());
create policy link_preview_budgets_update on link_preview_budgets for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());

grant select, insert, update on link_preview_budgets to nacho_app;

-- Pictures of previews that no longer belong to one, and the pictures a job is about to store. An object
-- is never removed right away (specification 7.4): file_cleanup removes it 30 days after it was last noted,
-- unless a preview still shows it; previews of the same address share their picture for a day after the
-- fetch.
create table link_preview_images_removed (
    space_id   uuid        not null references spaces (id) on delete cascade,
    object_key text        not null,
    removed_at timestamptz not null default now(),
    primary key (space_id, object_key)
);

create index link_preview_images_removed_at_idx on link_preview_images_removed (removed_at);

alter table link_preview_images_removed enable row level security;

create policy link_preview_images_removed_select on link_preview_images_removed for select
    using (space_id = nacho_space());
create policy link_preview_images_removed_insert on link_preview_images_removed for insert
    with check (space_id = nacho_space());
-- Noting a picture again moves its moment forward.
create policy link_preview_images_removed_update on link_preview_images_removed for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy link_preview_images_removed_delete on link_preview_images_removed for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on link_preview_images_removed to nacho_app;

-- Spaces with pictures of previews that were removed before removed_before; worker then removes their
-- objects per Space.
-- +goose StatementBegin
create function nacho_spaces_with_preview_images_to_remove(removed_before timestamptz, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from link_preview_images_removed where removed_at < removed_before limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_spaces_with_preview_images_to_remove(timestamptz, integer) from public;
grant execute on function nacho_spaces_with_preview_images_to_remove(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_with_preview_images_to_remove(timestamptz, integer);
drop table link_preview_images_removed;
drop table link_preview_budgets;
drop table link_previews;
alter table spaces drop column link_previews;
