-- name: ListShownPreviews :many
-- The previews of the given messages that have something to show, in the order of their links.
select *
from link_previews
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
  and state = 'ready'
order by message_id, position;

-- name: GetPreview :one
select *
from link_previews
where space_id = @space_id
  and message_id = @message_id
  and link_previews.position = sqlc.arg('position');

-- name: TakePreviewsOfMessage :many
-- Takes every preview of a message out, for an edit that puts back what it keeps.
delete from link_previews d
where d.space_id = @space_id
  and d.message_id = @message_id
  and d.position in (select l.position
                     from link_previews l
                     where l.space_id = @space_id
                       and l.message_id = @message_id
                     order by l.position
                     for update)
returning *;

-- name: InsertPreview :exec
insert into link_previews (space_id, message_id, position, url, state, title, description, site_name, image_key,
                           image_width, image_height, fetched_at, claimed_by, claimed_at)
values (@space_id, @message_id, @position, @url, @state, @title, @description, @site_name, @image_key,
        @image_width, @image_height, @fetched_at, @claimed_by, @claimed_at);

-- name: MarkPreviewRemoved :exec
-- Whoever wrote the message took the preview away: the row stays without what it showed.
update link_previews
set state        = 'removed',
    title        = '',
    description  = '',
    site_name    = '',
    image_key    = null,
    image_width  = null,
    image_height = null
where space_id = @space_id
  and message_id = @message_id
  and link_previews.position = sqlc.arg('position');

-- name: ClaimPendingPreviews :many
-- The previews of a message that wait for a fetch and that no other job holds: one that this job holds
-- already, after a pause or an attempt that failed, or one whose job has been away since stale.
update link_previews d
set claimed_by = @job_id,
    claimed_at = @now
where d.space_id = @space_id
  and d.message_id = @message_id
  and d.position in (select l.position
                     from link_previews l
                     where l.space_id = @space_id
                       and l.message_id = @message_id
                       and l.state = 'pending'
                       and (l.claimed_by is null or l.claimed_by = @job_id or l.claimed_at < @stale)
                     order by l.position
                     for no key update)
returning *;

-- name: HeldPreviewSince :one
-- When another job took the oldest waiting preview of the message that it still holds; no row if none.
select claimed_at
from link_previews
where space_id = @space_id
  and message_id = @message_id
  and state = 'pending'
  and claimed_by <> @job_id
  and claimed_at >= @stale
order by claimed_at
limit 1;

-- name: FindPreviewResult :one
-- An earlier fetch of the same address in the Space, no older than since: something to show first.
select *
from link_previews
where space_id = @space_id
  and url = @url
  and state in ('ready', 'empty')
  and fetched_at > @since
order by state = 'ready' desc, fetched_at desc
limit 1;

-- name: NotePreview :execrows
-- The result of a fetch, for every preview of the message that still waits for this address.
update link_previews d
set state        = @state,
    title        = @title,
    description  = @description,
    site_name    = @site_name,
    image_key    = @image_key,
    image_width  = @image_width,
    image_height = @image_height,
    fetched_at   = @fetched_at
where d.space_id = @space_id
  and d.message_id = @message_id
  and d.position in (select l.position
                     from link_previews l
                     where l.space_id = @space_id
                       and l.message_id = @message_id
                       and l.url = @url
                       and l.state = 'pending'
                     order by l.position
                     for no key update);

-- name: LockMessageOfPreviews :one
-- The job locks the message before its previews, as an edit and a deletion do; it takes no lock on the
-- conversation. A message of a deleted channel is none: the purge has noted the pictures of its previews
-- already, and a picture noted after that would be lost.
select m.*
from messages m
         join conversations c on c.space_id = m.space_id and c.id = m.conversation_id
where m.space_id = @space_id
  and m.id = @id
  and c.deleted_at is null
for update of m;

-- name: SpendPreviewBudget :one
-- Counts one fetch against the minute of the Space and returns the minute with what it has used, this
-- fetch included. A new minute starts once the last one is over (window_start before minute_ago).
insert into link_preview_budgets (space_id, window_start, used)
values (@space_id, @now, 1)
on conflict (space_id) do update
    set window_start = case
                           when link_preview_budgets.window_start <= sqlc.arg(minute_ago)::timestamptz then excluded.window_start
                           else link_preview_budgets.window_start end,
        used         = case
                           when link_preview_budgets.window_start <= sqlc.arg(minute_ago)::timestamptz then 1
                           else link_preview_budgets.used + 1 end
returning window_start, used;

-- name: NotePreviewImagesRemoved :exec
-- In the order of the keys, as every statement here writes several: two of them never wait for each other.
insert into link_preview_images_removed (space_id, object_key)
select @space_id, key
from unnest(@object_keys::text[]) as key
order by key
on conflict (space_id, object_key) do update set removed_at = excluded.removed_at;

-- name: ForgetRemovedPreviewImages :exec
delete from link_preview_images_removed
where space_id = @space_id
  and object_key = any (@object_keys::text[]);

-- name: ForgetPreviewImagesRemovedBefore :exec
-- What the cleanup has dealt with; a picture noted again in the meantime keeps its new note.
delete from link_preview_images_removed d
where d.space_id = @space_id
  and d.object_key in (select r.object_key
                       from link_preview_images_removed r
                       where r.space_id = @space_id
                         and r.object_key = any (@object_keys::text[])
                         and r.removed_at < @removed_before
                       order by r.object_key
                       for update);

-- name: LockDeletedConversation :execrows
-- The purge holds the deleted channel before its messages, in the order every transaction locks them. No row if the
-- channel is gone already, or was never deleted.
select 1
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is not null
for update;

-- name: NotePreviewImagesOfMessagesRemoved :exec
-- The pictures of the previews of messages that are about to go for good are noted for removal, each once, also where
-- several previews share one. The messages are locked before (LockMessagesToPurge).
insert into link_preview_images_removed (space_id, object_key)
select distinct l.space_id, l.image_key
from link_previews l
where l.space_id = @space_id
  and l.message_id = any (@message_ids::uuid[])
  and l.image_key is not null
order by l.image_key
on conflict (space_id, object_key) do update set removed_at = excluded.removed_at;

-- name: SpacesWithPreviewImagesToRemove :many
select nacho_spaces_with_preview_images_to_remove(@removed_before, @max_rows)::uuid as id;

-- name: ListPreviewImagesToRemove :many
-- Pictures removed before removed_before, and whether a preview still shows one: then it stays.
select r.object_key,
       exists (select 1
               from link_previews l
               where l.space_id = r.space_id
                 and l.image_key = r.object_key)::boolean as in_use
from link_preview_images_removed r
where r.space_id = @space_id
  and r.removed_at < @removed_before
order by r.removed_at
limit @max_rows;

-- name: RemovePreviewsExcept :exec
-- The previews of a deleted message go with its text, and those of a message whose copy of another one is cleared, except
-- for the links of its own text: message kept_ids[i] has kept_urls[i]. Their pictures are noted for removal. The messages
-- are locked before, and one call takes all of them, in the order of the locks.
with held as (
    select l.message_id, l.position
    from link_previews l
    where l.space_id = @space_id
      and l.message_id = any (@message_ids::uuid[])
      and not exists (
          select 1
          from (select unnest(@kept_ids::uuid[]) as message_id, unnest(@kept_urls::text[]) as url) k
          where k.message_id = l.message_id
            and k.url = l.url)
    order by l.message_id, l.position
    for update of l),
removed as (
    delete from link_previews d
    using held
    where d.space_id = @space_id
      and d.message_id = held.message_id
      and d.position = held.position
    returning d.space_id, d.image_key)
insert into link_preview_images_removed (space_id, object_key)
select distinct removed.space_id, removed.image_key
from removed
where removed.image_key is not null
order by removed.image_key
on conflict (space_id, object_key) do update set removed_at = excluded.removed_at;
