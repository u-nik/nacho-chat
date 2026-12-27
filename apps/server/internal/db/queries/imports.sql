-- The import of a Slack workspace (specification 3.34, 5.16).

-- name: CreateSpaceImport :one
insert into space_imports (space_id, id, created_by, language, file_name, file_size, object_key)
values (@space_id, @id, @created_by, @language, @file_name, @file_size, @object_key)
returning *;

-- name: GetSpaceImport :one
select *
from space_imports
where space_id = @space_id
  and id = @id;

-- name: LockSpaceImport :one
select *
from space_imports
where space_id = @space_id
  and id = @id
for no key update;

-- name: ListSpaceImports :many
-- The imports of a Space, the latest first; before_id is the last one of the previous page.
select *
from space_imports
where space_id = @space_id
  and id < @before_id
order by id desc
limit @max_rows;

-- name: NthNewestImportSince :one
-- When the import with this many newer ones was started, if that was after since.
select created_at
from space_imports
where space_id = @space_id
  and created_at > @since
order by created_at desc
limit 1 offset @skip;

-- name: ListImportOwners :many
-- Who started the imports, as members are shown.
select m.id, m.status, m.kind, m.role, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name
from memberships m
left join accounts a on a.id = m.account_id
where m.space_id = @space_id
  and m.id = any (@ids::uuid[]);

-- name: SumImports :many
-- What the channels of each of the imports hold together: all of them until the owner has chosen, those that were chosen
-- from then on.
select c.import_id,
       count(*)::integer as channels,
       coalesce(sum(c.messages), 0)::bigint as messages,
       coalesce(sum(c.imported), 0)::bigint as imported,
       coalesce(sum(c.files), 0)::bigint as files,
       coalesce(sum(c.left_out), 0)::bigint as left_out,
       coalesce(sum(c.unreadable), 0)::bigint as unreadable,
       coalesce(sum(c.workspace_emoji), 0)::bigint as workspace_emoji
from import_channels c
join space_imports i on i.space_id = c.space_id and i.id = c.import_id
where c.space_id = @space_id
  and c.import_id = any (@import_ids::uuid[])
  and (c.chosen or i.status in ('checking', 'ready'))
group by c.import_id;

-- name: SetSpaceImportStatus :one
update space_imports
set status      = @status,
    failure     = coalesce(sqlc.narg('failure'), failure),
    at_channel  = 0,
    at_day      = 0,
    at_message  = 0,
    open_turns  = 0,
    finished_at = case when @finished::boolean then now() end,
    updated_at  = now()
where space_id = @space_id
  and id = @id
returning *;

-- name: MoveSpaceImport :exec
-- Where the next batch goes on.
update space_imports
set at_channel = @at_channel,
    at_day     = @at_day,
    at_message = @at_message,
    updated_at = now()
where space_id = @space_id
  and id = @id;

-- name: BeginImportTurn :one
-- A job begins to read the archive. Returns how many turns have begun since one ended, this one included.
update space_imports
set open_turns = open_turns + 1
where space_id = @space_id
  and id = @id
  and status in ('checking', 'importing')
returning open_turns;

-- name: EndImportTurn :exec
-- The job came to its end, whatever came of it.
update space_imports
set open_turns = 0
where space_id = @space_id
  and id = @id
  and open_turns > 0;

-- name: NoteImportLists :exec
-- The people and channels of the export are read.
update space_imports
set listed                = true,
    unreadable            = @unreadable,
    private_conversations = @private_conversations,
    updated_at            = now()
where space_id = @space_id
  and id = @id;

-- name: NoteImportResult :exec
-- How many of those who wrote what is there now are members, and how many are not, for the report.
update space_imports
set members   = (select count(*) from import_people p
                 join memberships m on m.space_id = p.space_id and m.id = p.member_id and m.kind <> 'imported'
                 where p.space_id = @space_id and p.import_id = @id and p.wrote),
    stand_ins = (select count(*) from import_people p
                 join memberships m on m.space_id = p.space_id and m.id = p.member_id and m.kind = 'imported'
                 where p.space_id = @space_id and p.import_id = @id and p.wrote)
where space_id = @space_id
  and id = @id;

-- name: ForgetImportArchive :exec
-- The object is deleted: nothing lies under the key any more.
update space_imports
set object_key = null
where space_id = @space_id
  and id = @id;

-- name: AddImportPeople :exec
-- An alias list is written as one text, its parts separated by a space: an ID has none.
insert into import_people (space_id, import_id, source_id, name, email, bot, aliases)
select @space_id, @import_id, unnest(@source_ids::text[]), unnest(@names::text[]), unnest(@emails::text[]), unnest(@bots::boolean[]),
       string_to_array(unnest(@aliases::text[]), ' ')
on conflict (space_id, import_id, source_id) do nothing;

-- name: CountImportPeopleMessages :exec
-- Messages of people, and with them whoever the workspace did not list: they are named as their first message has it.
insert into import_people (space_id, import_id, source_id, name, bot, messages)
select @space_id, @import_id, unnest(@source_ids::text[]), unnest(@names::text[]), unnest(@bots::boolean[]), unnest(@counts::integer[])
on conflict (space_id, import_id, source_id) do update
set messages = import_people.messages + excluded.messages;

-- name: ListAllImportPeople :many
select source_id, name, email, bot, aliases, member_id
from import_people
where space_id = @space_id
  and import_id = @import_id
order by source_id;

-- name: ListImportPeople :many
-- A page of those who wrote something, whoever wrote most first, with the member each of them is: whoever has their
-- address as an active member, an ID of zeros for nobody. after_messages and after_id are the last entry of the previous page.
select p.source_id, p.name, p.email, p.bot, p.messages,
       coalesce(m.id, '00000000-0000-0000-0000-000000000000')::uuid as member_id, coalesce(nullif(m.display_name, ''), a.name, '')::text as member_name, coalesce(m.role, '')::text as member_role,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id
from import_people p
left join (accounts a join memberships m on m.account_id = a.id and m.space_id = nacho_space() and m.status = 'active')
       on p.email <> '' and a.deleted_at is null and lower(a.email) = p.email collate "pg_c_utf8"
where p.space_id = @space_id
  and p.import_id = @import_id
  and p.messages > 0
  and (p.messages < @after_messages::integer or (p.messages = @after_messages::integer and p.source_id > @after_id::text))
order by p.messages desc, p.source_id
limit @max_rows;

-- name: NoteImportPeople :exec
-- How many of those who wrote something are members, and how many are not, for the preview.
update space_imports i
set members   = counted.members,
    stand_ins = counted.others
from (select count(*) filter (where m.id is not null)::integer as members,
             count(*) filter (where m.id is null)::integer as others
      from import_people p
      left join (accounts a join memberships m on m.account_id = a.id and m.space_id = nacho_space() and m.status = 'active')
             on p.email <> '' and a.deleted_at is null and lower(a.email) = p.email collate "pg_c_utf8"
      where p.space_id = @space_id
        and p.import_id = @id
        and p.messages > 0) counted
where i.space_id = @space_id
  and i.id = @id;

-- name: DeleteImportPeople :exec
delete from import_people
where space_id = @space_id
  and import_id = @import_id;

-- name: AddImportChannels :exec
insert into import_channels (space_id, import_id, position, source_id, source_name, topic, description, archived, created_at, pins)
select @space_id, @import_id, unnest(@positions::integer[]), unnest(@source_ids::text[]), unnest(@source_names::text[]),
       unnest(@topics::text[]), unnest(@descriptions::text[]), unnest(@archived::boolean[]),
       nullif(unnest(@created_ats::timestamptz[]), 'epoch'::timestamptz), unnest(@pins::jsonb[]);

-- name: CountImportChannelContents :exec
update import_channels
set messages        = messages + @messages,
    first_at        = least(first_at, sqlc.narg('first_at')),
    last_at         = greatest(last_at, sqlc.narg('last_at')),
    files           = files + @files,
    left_out        = left_out + @left_out,
    unreadable      = unreadable + @unreadable,
    workspace_emoji = workspace_emoji + @workspace_emoji
where space_id = @space_id
  and import_id = @import_id
  and position = @position;

-- name: ListAllImportChannels :many
-- All of them, without what only one at a time is needed for.
select position, source_id, source_name, name, archived, chosen, conversation_id
from import_channels
where space_id = @space_id
  and import_id = @import_id
order by position;

-- name: ListImportChannelsAmong :many
-- What the channels with these IDs in the workspace are made of.
select source_id, topic, description, created_at
from import_channels
where space_id = @space_id
  and import_id = @import_id
  and source_id = any (@source_ids::text[]);

-- name: GetImportChannelPins :one
select pins
from import_channels
where space_id = @space_id
  and import_id = @import_id
  and position = @position;

-- name: ListImportChannels :many
-- A page of the channels in the order of the export; after_position is the last one of the previous page.
select *
from import_channels
where space_id = @space_id
  and import_id = @import_id
  and position > @after_position
  and (chosen or not @only_chosen::boolean)
order by position
limit @max_rows;

-- name: NameImportChannels :exec
update import_channels c
set name = named.name
from (select unnest(@positions::integer[]) as position, unnest(@names::text[]) as name) named
where c.space_id = @space_id
  and c.import_id = @import_id
  and c.position = named.position;

-- name: ForgetImportPins :exec
-- Once the messages are pinned, who pinned them in the workspace is of no use any more.
update import_channels
set pins = '[]'
where space_id = @space_id
  and import_id = @import_id;

-- name: ChooseImportChannels :execrows
update import_channels c
set name            = picked.name,
    chosen          = true,
    conversation_id = picked.conversation_id
from (select unnest(@source_ids::text[]) as source_id, unnest(@names::text[]) as name, unnest(@conversation_ids::uuid[]) as conversation_id) picked
where c.space_id = @space_id
  and c.import_id = @import_id
  and c.source_id = picked.source_id;

-- name: CountImported :exec
update import_channels
set imported = imported + @messages
where space_id = @space_id
  and import_id = @import_id
  and position = @position;

-- name: DeleteImportChannels :exec
-- What was not chosen is of no use once an import has ended; with everything, neither is the rest.
delete from import_channels
where space_id = @space_id
  and import_id = @import_id
  and (not chosen or @everything::boolean);

-- name: ListActiveMembersByEmail :many
-- Who of these addresses, in lower case, belongs to an active member.
select lower(a.email)::text as email, m.id
from accounts a
join memberships m on m.account_id = a.id and m.space_id = @space_id and m.status = 'active'
where a.deleted_at is null
  and lower(a.email) = any (@emails::text[]);

-- name: ListImportedMembers :many
-- The stand-ins earlier imports made for the same people: by the address, and without one by the ID.
select member_id, source_id, email
from imported_members
where space_id = @space_id
  and (email = any (@emails::text[]) or (email is null and source_id = any (@source_ids::text[])));

-- name: CreateImportedMemberships :exec
-- A member with the status 'removed' is on no list and in no count, and still the author of what it wrote.
insert into memberships (space_id, id, account_id, role, status, kind, display_name)
select @space_id, unnest(@ids::uuid[]), null, 'member', 'removed', 'imported', unnest(@names::text[]);

-- name: CreateImportedMembers :exec
insert into imported_members (space_id, member_id, import_id, source_id, email)
select @space_id, unnest(@member_ids::uuid[]), @import_id, unnest(@source_ids::text[]), nullif(unnest(@emails::text[]), '');

-- name: SetImportPeopleMembers :exec
update import_people p
set member_id = known.member_id
from (select unnest(@source_ids::text[]) as source_id, unnest(@member_ids::uuid[]) as member_id) known
where p.space_id = @space_id
  and p.import_id = @import_id
  and p.source_id = known.source_id;

-- name: NoteImportAuthors :exec
-- Something these people wrote is there: others are only mentioned, or reacted.
update import_people
set wrote = true
where space_id = @space_id
  and import_id = @import_id
  and source_id = any (@source_ids::text[])
  and not wrote;

-- name: GetImportedMemberByEmail :one
-- The stand-in of an address, for whoever joins with it; accounts have confirmed theirs (specification 3.1).
select member_id
from imported_members
where space_id = @space_id
  and email = lower(sqlc.arg(email)::text collate "pg_c_utf8");

-- name: GetImportedMemberEmail :one
select email
from imported_members
where space_id = @space_id
  and member_id = @member_id;

-- name: ConvertImportedMember :execrows
-- The person joins the Space: their stand-in becomes their membership, under the same member ID, as ConvertStandIn
-- does for an external member.
update memberships
set kind         = 'person',
    account_id   = @account_id,
    role         = @role,
    status       = 'active',
    display_name = '',
    guest_until  = sqlc.narg('guest_until'),
    created_at   = now(),
    updated_at   = now()
where space_id = @space_id
  and id = @id
  and kind = 'imported';

-- name: DeleteImportedMember :exec
delete from imported_members
where space_id = @space_id
  and member_id = @member_id;

-- name: ForgetImportedAddress :exec
-- Whoever has the address is a member again, with messages of their own: the stand-in an import made meanwhile stays the
-- author of its messages, and nobody needs the address any more. The row stays, so that an import which is cancelled
-- finds what it made.
update imported_members i
set email = null
from accounts a
where i.space_id = @space_id
  and a.id = @account_id
  and i.email = lower(a.email collate "pg_c_utf8");

-- name: ListStandInsToDiscard :many
-- The stand-ins an import made and nobody has become, for its removal: after its channels, nothing refers to them.
select i.member_id
from imported_members i
join memberships m on m.space_id = i.space_id and m.id = i.member_id and m.kind = 'imported'
where i.space_id = @space_id
  and i.import_id = @import_id
order by i.member_id
limit @max_rows;

-- name: LockStandInsToDiscard :exec
select id
from memberships
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for update;

-- name: RemoveStandIns :one
-- Removes stand-ins of which nothing is left; no other member (nacho_remove_stand_ins).
select nacho_remove_stand_ins(@ids::uuid[])::integer;

-- name: SpacesWithStaleImports :many
select nacho_spaces_with_stale_imports(@archives_before, @uploads_before, @stuck_before, @max_rows);

-- name: ListStaleImports :many
-- The imports of a Space the job that cleans up looks at (nacho_spaces_with_stale_imports).
select *
from space_imports
where space_id = @space_id
  and ((object_key is not null and created_at < @archives_before)
       or (object_key is not null and status in ('done', 'cancelled', 'failed') and finished_at < @uploads_before)
       or (status = 'uploading' and updated_at < @uploads_before)
       or (status in ('checking', 'importing', 'cancelling') and updated_at < @stuck_before))
order by id
limit @max_rows;

-- name: CreateImportingConversation :exec
-- A channel an import writes: hidden like a deleted one until the import is finished (PublishConversation).
insert into conversations (space_id, id, kind, name, topic, description, deleted_at, importing, created_at)
values (@space_id, @id, 'public', @name::text, @topic, @description, now(), true, @created_at);

-- name: LockImportingConversation :one
select *
from conversations
where space_id = @space_id
  and id = @id
  and importing
for update;

-- name: LockImportingConversations :many
select *
from conversations
where space_id = @space_id
  and id = any (@ids::uuid[])
  and importing
order by id
for update;

-- name: ListTakenChannelNames :many
-- The names of all channels of the Space: there are as many as it may have (MaxChannelsPerSpace).
select name::text as name
from conversations
where space_id = @space_id
  and deleted_at is null
  and name is not null;

-- name: SetConversationSeq :exec
update conversations
set last_seq = @last_seq
where space_id = @space_id
  and id = @id;

-- name: PublishConversation :one
-- The channel appears, under the name that is free now; with keep_forever, it has that as a period of its own (3.35).
update conversations
set name          = @name::text,
    archived_at   = case when @archived::boolean then now() end,
    deleted_at    = null,
    importing     = false,
    imported_at   = now(),
    retention_own = @keep_forever::boolean,
    updated_at    = now()
where space_id = @space_id
  and id = @id
  and importing
returning *;

-- name: DiscardConversation :execrows
-- A channel of a cancelled import is a deleted one from now on, for the job that removes those.
update conversations
set importing = false
where space_id = @space_id
  and id = @id
  and importing;

-- name: CountConversationsAmong :one
select count(*)
from conversations
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: ListMessagesAmong :many
select id, thread_root_id
from messages
where space_id = @space_id
  and id = any (@ids::uuid[]);

-- name: LockImportedRoots :many
-- The messages that got replies in a batch, with what they know of their threads.
select id, reply_count, last_reply_seq, last_reply_at, reply_authors
from messages
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for no key update;

-- name: CreateImportedMessages :exec
-- A batch of messages of a channel an import writes, with the threads as far as the batch knows them. A seq of 0 in
-- conversation_seqs, a time of the epoch and an ID of zeros stand for none. The authors of the replies are one text for
-- each message, separated by a comma.
insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, kind, thread_root_id, conversation_seq,
                      created_at, edited_at, deleted_at, reply_count, last_reply_seq, last_reply_at, reply_authors, search_indexed)
select @space_id, r.id, @conversation_id, r.seq, r.author_id, r.id, r.body, r.kind,
       nullif(r.thread_root_id, '00000000-0000-0000-0000-000000000000'), nullif(r.conversation_seq, 0),
       r.created_at, nullif(r.edited_at, 'epoch'), nullif(r.deleted_at, 'epoch'),
       r.reply_count, r.reply_count, nullif(r.last_reply_at, 'epoch'), string_to_array(r.reply_authors, ',')::uuid[], true
from (select unnest(@ids::uuid[]) as id, unnest(@seqs::bigint[]) as seq, unnest(@author_ids::uuid[]) as author_id,
             unnest(@bodies::text[]) as body, unnest(@kinds::text[]) as kind, unnest(@thread_root_ids::uuid[]) as thread_root_id,
             unnest(@conversation_seqs::bigint[]) as conversation_seq, unnest(@created_ats::timestamptz[]) as created_at,
             unnest(@edited_ats::timestamptz[]) as edited_at, unnest(@deleted_ats::timestamptz[]) as deleted_at,
             unnest(@reply_counts::integer[]) as reply_count, unnest(@last_reply_ats::timestamptz[]) as last_reply_at,
             unnest(@reply_authors::text[]) as reply_authors) r;

-- name: NoteImportedReplies :exec
-- The threads of earlier batches that go on, as their first messages know them now.
update messages m
set reply_count    = r.reply_count,
    last_reply_seq = r.reply_count,
    last_reply_at  = r.last_reply_at,
    reply_authors  = string_to_array(r.reply_authors, ',')::uuid[]
from (select unnest(@ids::uuid[]) as id, unnest(@reply_counts::integer[]) as reply_count,
             unnest(@last_reply_ats::timestamptz[]) as last_reply_at, unnest(@reply_authors::text[]) as reply_authors) r
where m.space_id = @space_id
  and m.id = r.id;

-- name: AddImportedReactions :exec
insert into reactions (space_id, message_id, emoji, emoji_key, member_id, message_author_id, created_at)
select @space_id, unnest(@message_ids::uuid[]), unnest(@emoji::text[]), unnest(@emoji_keys::text[]), unnest(@member_ids::uuid[]),
       unnest(@message_author_ids::uuid[]), unnest(@created_ats::timestamptz[])
on conflict do nothing;

-- name: AddImportedPins :exec
-- Of the messages that are there; one that was left out cannot be pinned.
insert into pinned_messages (space_id, conversation_id, message_id, pinned_by, pinned_at)
select @space_id, @conversation_id, p.message_id, p.pinned_by, p.pinned_at
from (select unnest(@message_ids::uuid[]) as message_id, unnest(@pinned_by::uuid[]) as pinned_by, unnest(@pinned_ats::timestamptz[]) as pinned_at) p
join messages m on m.space_id = @space_id and m.id = p.message_id and m.deleted_at is null
on conflict do nothing;
