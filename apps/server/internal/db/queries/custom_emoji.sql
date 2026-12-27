-- name: CountCustomEmoji :one
-- The emoji the Space has not removed: what counts toward its limit.
select count(*)::integer
from custom_emoji
where space_id = @space_id
  and removed_at is null;

-- name: CreateCustomEmoji :one
-- animation is null for an emoji that stands still.
insert into custom_emoji (space_id, id, name, image_id, media_type, data, animation, created_by)
values (@space_id, @id, @name, @image_id, @media_type, @data, @animation, @created_by)
returning id, name, image_id, (animation is not null)::boolean as animated, created_by, created_at;

-- name: ListCustomEmoji :many
-- One page of the emoji the Space has not removed, by name; after_name is the last one of the previous page. Names are
-- unique among them and need no collation: they are lowercase letters, digits, - and _.
select id, name, image_id, (animation is not null)::boolean as animated, created_by, created_at
from custom_emoji
where space_id = @space_id
  and removed_at is null
  and name > @after_name::text
order by name
limit @max_rows;

-- name: GetCustomEmoji :one
-- An emoji the Space has not removed.
select id, name, image_id, (animation is not null)::boolean as animated, created_by, created_at
from custom_emoji
where space_id = @space_id
  and id = @id
  and removed_at is null;

-- name: GetCustomEmojiByName :one
-- The emoji the Space has not removed under a name, as somebody types it between colons.
select id
from custom_emoji
where space_id = @space_id
  and name = @name
  and removed_at is null;

-- name: LockCustomEmoji :one
-- An emoji the Space has not removed, held for its removal.
select id, name, image_id, created_by, created_at
from custom_emoji
where space_id = @space_id
  and id = @id
  and removed_at is null
for no key update;

-- name: RemoveCustomEmoji :exec
update custom_emoji
set removed_at = now()
where space_id = @space_id
  and id = @id
  and removed_at is null;

-- name: GetCustomEmojiImage :one
-- The picture of an emoji, also of a removed one: messages and reactions that used it still show it.
select image_id, media_type, data
from custom_emoji
where space_id = @space_id
  and id = @id;

-- name: GetCustomEmojiAnimation :one
-- The animation of an emoji, also of a removed one, like its picture; none for an emoji that stands still.
select image_id, animation
from custom_emoji
where space_id = @space_id
  and id = @id
  and animation is not null;

-- name: IsLiveCustomEmoji :one
-- Whether the Space has this emoji and has not removed it: only such an emoji is a new reaction.
select exists (select 1
               from custom_emoji
               where space_id = @space_id
                 and id = @id
                 and removed_at is null);

-- name: AddCustomEmojiUses :exec
-- Notes that the text of a message uses these emoji, as far as the Space has them and has not removed them: a removed
-- emoji stays with what used it before, and a text written afterwards does not take it up.
insert into custom_emoji_uses (space_id, emoji_id, message_id)
select e.space_id, e.id, @message_id::uuid
from custom_emoji e
where e.space_id = @space_id
  and e.id = any (@ids::uuid[])
  and e.removed_at is null
on conflict do nothing;

-- name: AddCustomEmojiUse :exec
-- Notes that a reaction of a message uses an emoji the caller found there a moment before: also if it was removed in
-- between, since the reaction is stored either way and keeps it.
insert into custom_emoji_uses (space_id, emoji_id, message_id)
values (@space_id, @emoji_id, @message_id)
on conflict do nothing;

-- name: ListCustomEmojiRefs :many
-- The emoji behind tokens of some messages, also removed ones, and of these messages the ones that used each while it
-- was there: a removed emoji shows only in those. An emoji that does not exist (any more) is missing.
select e.id,
       e.name,
       e.image_id,
       (e.animation is not null)::boolean as animated,
       (e.removed_at is not null)::boolean as removed,
       coalesce(array_agg(u.message_id) filter (where u.message_id is not null), '{}')::uuid[] as used_by
from custom_emoji e
left join custom_emoji_uses u
  on u.space_id = e.space_id and u.emoji_id = e.id and u.message_id = any (@message_ids::uuid[])
where e.space_id = @space_id
  and e.id = any (@ids::uuid[])
group by e.space_id, e.id;

-- name: RemoveUnusedCustomEmoji :one
-- The question runs across Spaces, so the schema answers it through a function of its own.
select nacho_remove_unused_emoji(@removed_before, @max_rows);

-- name: ListCustomEmojiForExport :many
-- Every emoji of the Space that is still stored, removed ones included, by ID; after is the last one of the previous
-- page.
select id, name, media_type, data, animation, created_by, created_at, removed_at
from custom_emoji
where space_id = @space_id
  and id > @after
order by id
limit @max_rows;

-- name: ListAuditCustomEmoji :many
-- The names of emoji for the audit log, as they are now; one that was deleted is missing.
select id, name
from custom_emoji
where space_id = @space_id
  and id = any (@ids::uuid[]);
