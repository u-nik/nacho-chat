-- Shared channels between Spaces (specification 3.27, 5.14). Every query reads and writes the Space of its
-- transaction only; what crosses to the other Space is a job, which runs one transaction in each.

-- name: GetSharedConversation :one
-- The link of a conversation, also one that has ended.
select *
from shared_conversations
where space_id = @space_id
  and conversation_id = @conversation_id;

-- name: LockSharedConversation :one
-- The link of a conversation that has not ended, locked for a change of the link or of what has been applied of the
-- other side's members.
select *
from shared_conversations
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null
for update;

-- name: ListSharedConversationsAmong :many
-- Which of these conversations are shared now, and with whom: for showing them.
select conversation_id, peer_space_name, origin, created_at
from shared_conversations
where space_id = @space_id
  and conversation_id = any (@conversation_ids::uuid[])
  and ended_at is null;

-- name: ListSharedChannels :many
-- The channels of the Space that are shared now, by name: for the page in the settings. A Space has few. joined says
-- whether the reader belongs to the channel: a private one is not shown to anybody else.
select l.conversation_id, l.peer_space_name, l.origin, l.created_at, c.name::text as name, c.kind, c.member_count,
       exists (select 1 from conversation_members cm
               where cm.space_id = l.space_id and cm.conversation_id = l.conversation_id and cm.member_id = @reader_id)::boolean as joined
from shared_conversations l
join conversations c on c.space_id = l.space_id and c.id = l.conversation_id and c.deleted_at is null
where l.space_id = @space_id
  and l.ended_at is null
  and c.kind in ('public', 'private')
order by c.name, l.conversation_id
limit @max_rows;

-- name: StartSharedConversation :one
-- A conversation is linked to its copy. One that was shared before and ended is shared anew: what was applied of the
-- former other side counts no more.
insert into shared_conversations (space_id, conversation_id, peer_space_id, peer_conversation_id, peer_space_name, origin)
values (@space_id, @conversation_id, @peer_space_id, @peer_conversation_id, @peer_space_name, @origin)
on conflict (space_id, conversation_id) do update
    set peer_space_id        = excluded.peer_space_id,
        peer_conversation_id = excluded.peer_conversation_id,
        peer_space_name      = excluded.peer_space_name,
        origin               = excluded.origin,
        peer_members_seq     = 0,
        created_at           = now(),
        ended_at             = null
returning *;

-- name: EndSharedConversation :one
-- The link ends; its row stays, so that the conversation still knows whom it was shared with.
update shared_conversations
set ended_at = now()
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null
returning *;

-- name: CountMembersChange :one
-- Counts a change of who belongs to a shared conversation; the job that copies the members carries the count.
update shared_conversations
set members_seq = members_seq + 1
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null
returning members_seq;

-- name: ApplyPeerMembers :execrows
-- Notes that the members of the other side up to this count are applied here; nothing if a later count already is.
update shared_conversations
set peer_members_seq = @seq
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null
  and peer_members_seq < @seq;

-- name: ListSharedConversationsWithPeer :many
-- The conversations the Space shares with another Space now.
select conversation_id
from shared_conversations
where space_id = @space_id
  and peer_space_id = @peer_space_id
  and ended_at is null
order by conversation_id;

-- name: ListDirectMessagesSharedAlong :many
-- The direct messages the Space shares with the other Spaces it shares these channels with: they end with the last
-- shared channel. With private_only, only private channels among them count: those go with their last member.
select direct.conversation_id
from shared_conversations direct
join conversations c on c.space_id = direct.space_id and c.id = direct.conversation_id
where direct.space_id = @space_id
  and direct.ended_at is null
  and c.kind not in ('public', 'private')
  and direct.peer_space_id in (select l.peer_space_id
                               from shared_conversations l
                               join conversations channel on channel.space_id = l.space_id and channel.id = l.conversation_id
                               where l.space_id = @space_id
                                 and l.conversation_id = any (@channel_ids::uuid[])
                                 and l.ended_at is null
                                 and (channel.kind = 'private'
                                      or (channel.kind = 'public' and not @private_only::boolean)));

-- name: ListSharedConversationsOfMember :many
-- The shared conversations a member belongs to: whose copies show the member's name and picture.
select l.conversation_id
from shared_conversations l
join conversation_members cm on cm.space_id = l.space_id and cm.conversation_id = l.conversation_id
where l.space_id = @space_id
  and cm.member_id = @member_id
  and l.ended_at is null
order by l.conversation_id;

-- name: ListSharedMemberSources :many
-- Who belongs to a shared conversation as the other Space is to show them: its people and bots, not the external
-- members, who are the other Space's own. A removed member has left every channel already.
select m.id, m.kind, m.account_id, coalesce(nullif(m.display_name, ''), a.name, '')::text as name,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and m.kind <> 'external'
  and m.status in ('active', 'deactivated')
order by m.id
limit @max_rows;

-- name: GetSharedMemberSource :one
-- One member as the other Space is to show them: the author of a message that is copied. named_account is whose account
-- the name is from: that of the member, or of whom a stand-in stands for.
select m.id, m.kind, m.account_id, coalesce(nullif(m.display_name, ''), a.name, '')::text as name,
       coalesce(m.avatar_id, a.avatar_id) as avatar_id, coalesce(m.account_id, e.peer_account_id) as named_account
from memberships m
left join accounts a on a.id = m.account_id
left join external_members e on e.space_id = m.space_id and e.member_id = m.id
where m.space_id = @space_id
  and m.id = @id;

-- name: GetExternalMember :one
-- The external member that stands for a member of the other Space here.
select e.member_id, e.forgotten, m.status, m.display_name, m.external_space, m.avatar_id
from external_members e
join memberships m on m.space_id = e.space_id and m.id = e.member_id
where e.space_id = @space_id
  and e.peer_space_id = @peer_space_id
  and e.peer_member_id = @peer_member_id;

-- name: StandInForgotten :one
-- Whether a stand-in forgot whom it stands for, the person having deleted their account; no row for a member that is no
-- stand-in (any more).
select forgotten
from external_members
where space_id = @space_id
  and member_id = @member_id;

-- name: ListExternalMembersOf :many
-- Whom these external members stand for in the other Space.
select member_id, peer_space_id, peer_member_id
from external_members
where space_id = @space_id
  and member_id = any (@member_ids::uuid[]);

-- name: ListExternalMembersFor :many
-- The external members that stand for these members of the other Space here.
select member_id, peer_member_id
from external_members
where space_id = @space_id
  and peer_space_id = @peer_space_id
  and peer_member_id = any (@peer_member_ids::uuid[]);

-- name: CreateExternalMembership :exec
-- Removed if the member belongs to no conversation yet: the copy of a message can come before the copy of who joined.
insert into memberships (space_id, id, account_id, role, status, kind, display_name, external_space)
values (@space_id, @id, null, 'member', @status, 'external', @display_name, @external_space);

-- name: CreateExternalMember :exec
insert into external_members (space_id, member_id, peer_space_id, peer_member_id, peer_account_id, forgotten)
values (@space_id, @member_id, @peer_space_id, @peer_member_id, @peer_account_id, @forgotten);

-- name: UpdateExternalMembership :execrows
-- A new name of the member or of the other Space, or the member back after the connection was shared anew. Without
-- status the member keeps theirs: only who joins a conversation comes back.
update memberships
set display_name   = @display_name::text,
    external_space = @external_space::text,
    status         = coalesce(sqlc.narg(status)::text, status),
    updated_at     = now()
where space_id = @space_id
  and id = @id
  and kind = 'external'
  and (display_name, coalesce(external_space, ''), status)
      is distinct from (@display_name::text, @external_space::text, coalesce(sqlc.narg(status)::text, status));

-- name: ListExternalMembersInConversation :many
-- The external members of a conversation, with whom they stand for.
select cm.member_id, e.peer_member_id
from conversation_members cm
join external_members e on e.space_id = cm.space_id and e.member_id = cm.member_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and e.peer_space_id = @peer_space_id
order by cm.member_id;

-- name: RemoveExternalMembersOfPeer :many
-- Ends the conversations' membership of the external members of the other Space, once the link has ended: they stay
-- the authors of what they wrote.
delete from conversation_members d
where d.space_id = @space_id
  and d.conversation_id = @conversation_id
  and d.member_id in (select cm.member_id
                      from conversation_members cm
                      join external_members e on e.space_id = cm.space_id and e.member_id = cm.member_id
                      where cm.space_id = @space_id
                        and cm.conversation_id = @conversation_id
                        and e.peer_space_id = @peer_space_id
                      order by cm.member_id
                      for update of cm)
returning d.member_id;

-- name: RemoveUnsharedExternalMembers :exec
-- External members of the other Space who belong to no conversation shared with it any more count as removed: they
-- are shown as former members and nothing picks them.
update memberships d
set status = 'removed', updated_at = now()
where d.space_id = @space_id
  and d.id in (select m.id
               from memberships m
               join external_members e on e.space_id = m.space_id and e.member_id = m.id
               where m.space_id = @space_id
                 and e.peer_space_id = @peer_space_id
                 and m.status = 'active'
                 and not exists (select 1
                                 from conversation_members cm
                                 join shared_conversations l on l.space_id = cm.space_id and l.conversation_id = cm.conversation_id
                                 where cm.space_id = m.space_id and cm.member_id = m.id and l.ended_at is null)
               order by m.id
               for no key update of m);

-- name: GetMessageAnywhere :one
-- A message by its ID, in whichever conversation of the Space it stands: the original of a copy, or the root of a reply.
select *
from messages
where space_id = @space_id
  and id = @id;

-- name: LockMessageAnywhere :one
select *
from messages
where space_id = @space_id
  and id = @id
for update;

-- name: CountOwnMembersAmong :many
-- How many of the members of each of these conversations are the Space's own, not external members.
select cm.conversation_id, count(*)::integer as members
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
where cm.space_id = @space_id
  and cm.conversation_id = any (@conversation_ids::uuid[])
  and m.kind <> 'external'
group by cm.conversation_id;

-- name: CreateCopiedMessage :one
-- The copy of a message of the other Space: its ID, client ID, time, label and application, a sequence number of this
-- conversation, and the external member as its author. Like CreateMessage, in the search index at once.
insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, kind, thread_root_id, search_indexed,
                      label_name, label_emoji, via, created_at, peer_revision, peer_message_id, conversation_seq)
values (@space_id, @id, @conversation_id, @seq, @author_id, @client_id, @body, @kind, @thread_root_id, true,
        sqlc.narg('label_name'), sqlc.narg('label_emoji'), sqlc.narg('via'), @created_at, @peer_revision::integer,
        @peer_message_id::uuid, sqlc.narg('conversation_seq'))
returning *;

-- name: SetPeerRevision :execrows
-- Notes which revision of which message of the other side this message now reflects; nothing if a later one of the
-- same message already is.
update messages
set peer_revision   = @peer_revision::integer,
    peer_message_id = @peer_message_id::uuid
where space_id = @space_id
  and id = @id
  and (peer_message_id is distinct from @peer_message_id::uuid or coalesce(peer_revision, 0) < @peer_revision::integer);

-- name: ListOwnReactions :many
-- The reactions to a message of the Space's own people and bots: what the other Space's copy is to show of them.
select r.emoji, coalesce(r.emoji_key, nacho_emoji_key(r.emoji))::text as emoji_key, r.member_id
from reactions r
join memberships m on m.space_id = r.space_id and m.id = r.member_id
where r.space_id = @space_id
  and r.message_id = @message_id
  and m.kind <> 'external'
order by r.created_at, r.member_id;

-- name: ListExternalReactions :many
-- The reactions to a message of the external members that stand for the other Space's people.
select coalesce(r.emoji_key, nacho_emoji_key(r.emoji))::text as emoji_key, r.emoji, r.member_id, e.peer_member_id
from reactions r
join external_members e on e.space_id = r.space_id and e.member_id = r.member_id
where r.space_id = @space_id
  and r.message_id = @message_id
  and e.peer_space_id = @peer_space_id;

-- name: CreatePendingFileCopy :exec
-- The copy of a file of the other Space's message, recorded before its object is copied: not attached and not
-- released yet, so that nobody sees it and the cleanup of unsent uploads withdraws it if it never gets further. It is
-- not scanned again, so one that was "not scanned" stays marked as such.
insert into files (space_id, id, conversation_id, uploader_id, name, size, media_type, object_key, status, unscanned, width,
                   height, thumbnail_key, thumbnail_width, thumbnail_height, thumbnail_size, duration_ms, video_width,
                   video_height, original_id)
values (@space_id, @id, @conversation_id, @uploader_id, @name, @size, @media_type, @object_key, 'uploading', @unscanned,
        sqlc.narg('width'), sqlc.narg('height'), sqlc.narg('thumbnail_key'), sqlc.narg('thumbnail_width'),
        sqlc.narg('thumbnail_height'), sqlc.narg('thumbnail_size'), sqlc.narg('duration_ms'), sqlc.narg('video_width'),
        sqlc.narg('video_height'), @original_id);

-- name: ListPendingFileCopies :many
-- The copies of these files of the other Space that are recorded and not attached yet.
select id, original_id, object_key, thumbnail_key
from files
where space_id = @space_id
  and conversation_id = @conversation_id
  and original_id = any (@original_ids::uuid[])
  and message_id is null
  and deleted_at is null;

-- name: AttachFileCopy :execrows
-- The object of a copied file is in place: the file joins its message, cleared like its original.
update files
set message_id = @message_id,
    position   = @position,
    status     = 'released'
where space_id = @space_id
  and id = @id
  and message_id is null
  and deleted_at is null;

-- name: ListRemovedAttachments :many
-- The files a message has lost: deleted, from the message or with it. A file never comes back, so a copy that lacks
-- one of them may lose it whatever else the job that reads this missed.
select id
from files
where space_id = @space_id
  and message_id = @message_id::uuid
  and deleted_at is not null;

-- name: ListFileCopiesOfMessage :many
-- Every file a copied message has carried here, also one removed since, with the file of the other Space it copies.
select id, original_id, deleted_at, object_key, thumbnail_key
from files
where space_id = @space_id
  and message_id = @message_id;

-- name: CreateChannelInvitation :one
insert into channel_invitations (space_id, id, conversation_id, token_hash, created_by, expires_at)
values (@space_id, @id, @conversation_id, @token_hash, @created_by, @expires_at)
returning *;

-- name: RevokeOpenChannelInvitationsOfSpace :execrows
-- Takes back every open invitation of a Space that is being deleted: restoring it does not make them valid again.
update channel_invitations d
set revoked_at = now()
where d.space_id = @space_id
  and d.id in (select l.id
               from channel_invitations l
               where l.space_id = @space_id
                 and l.revoked_at is null
                 and l.accepted_at is null
               order by l.id
               for no key update);

-- name: RevokeOpenChannelInvitations :execrows
-- Takes back what is still open for a channel: before a new invitation, and when the channel is shared or gone.
update channel_invitations
set revoked_at = now()
where space_id = @space_id
  and conversation_id = @conversation_id
  and revoked_at is null
  and accepted_at is null;

-- name: RevokeChannelInvitation :one
update channel_invitations
set revoked_at = now()
where space_id = @space_id
  and id = @id
  and revoked_at is null
  and accepted_at is null
returning *;

-- name: ListOpenChannelInvitations :many
-- The open invitations of the Space's channels; an expired one is open no more. joined says whether the reader
-- belongs to the channel: a private one is not shown to anybody else.
select i.id, i.conversation_id, i.created_by, i.created_at, i.expires_at, c.name::text as channel_name, c.kind,
       exists (select 1 from conversation_members cm
               where cm.space_id = i.space_id and cm.conversation_id = i.conversation_id and cm.member_id = @reader_id)::boolean as joined
from channel_invitations i
join conversations c on c.space_id = i.space_id and c.id = i.conversation_id and c.deleted_at is null
where i.space_id = @space_id
  and i.revoked_at is null
  and i.accepted_at is null
  and i.expires_at > now()
  and (sqlc.narg(conversation_id)::uuid is null or i.conversation_id = sqlc.narg(conversation_id)::uuid)
  and (sqlc.narg(invitation_id)::uuid is null or i.id = sqlc.narg(invitation_id)::uuid)
order by i.created_at desc, i.id
limit @max_rows;

-- name: PreviewChannelInvitation :one
-- Across Spaces, through a function of the schema: whoever presents the token sees the Space and the channel.
select space_id::uuid as space_id, invitation_id::uuid as invitation_id, conversation_id::uuid as conversation_id,
       space_name::text as space_name, space_icon::text as space_icon, channel_name::text as channel_name,
       expires_at::timestamptz as expires_at
from nacho_channel_invitation(@token_hash);

-- name: AcceptChannelInvitation :one
-- Across Spaces, through a function of the schema: uses up the invitation for the Space of the transaction.
select space_id::uuid as space_id, conversation_id::uuid as conversation_id, space_name::text as space_name,
       channel_name::text as channel_name
from nacho_accept_channel_invitation(@token_hash);

-- name: AccountsInPeer :many
-- Across Spaces, through a function of the schema: which of these accounts are active members of the other Space.
select account_id::uuid as account_id
from nacho_accounts_in_peer(@peer_space_id, @account_ids::uuid[]);

-- name: SharesSharedChannel :one
-- Whether a member and an external member belong to a channel shared now with the external member's space: whom one
-- may write to directly (specification 3.27).
select exists (
    select 1
    from conversation_members mine
    join conversation_members theirs on theirs.space_id = mine.space_id and theirs.conversation_id = mine.conversation_id
    join conversations c on c.space_id = mine.space_id and c.id = mine.conversation_id
                         and c.kind in ('public', 'private') and c.deleted_at is null
    join shared_conversations l on l.space_id = mine.space_id and l.conversation_id = mine.conversation_id
                                and l.ended_at is null and l.peer_space_id = @peer_space_id
    where mine.space_id = @space_id
      and mine.member_id = @member_id
      and theirs.member_id = @external_id
)::boolean;

-- name: ListAccountStandIns :many
-- The external members that stand for this account here, through memberships it has in other Spaces, the oldest
-- first: an account that joins the Space becomes the oldest, and the others make way for it.
select e.member_id, e.peer_space_id, e.peer_member_id
from external_members e
join memberships m on m.space_id = e.space_id and m.id = e.member_id and m.kind = 'external'
where e.space_id = @space_id
  and e.peer_account_id = @account_id
order by e.member_id;

-- name: ListMembershipsOfAccounts :many
-- Which of these accounts are active members of this Space themselves: in a channel this Space shared they take part as
-- such, not as stand-ins of the other Space (specification 3.27), as nacho_accounts_in_peer counts them.
select account_id::uuid, id
from memberships
where space_id = @space_id
  and kind = 'person'
  and account_id = any (@account_ids::uuid[])
  and status = 'active';

-- name: ConvertStandIn :exec
-- The account joins the Space itself: its stand-in becomes its membership, under the same member ID, so that what it
-- wrote here keeps its author. Name and picture are the account's from now on.
update memberships
set kind           = 'person',
    account_id     = @account_id,
    role           = @role,
    status         = 'active',
    display_name   = '',
    external_space = null,
    avatar_id      = null,
    guest_until    = sqlc.narg('guest_until'),
    updated_at     = now()
where space_id = @space_id
  and id = @id
  and kind = 'external';

-- name: DeleteExternalMember :exec
delete from external_members
where space_id = @space_id
  and member_id = @member_id;

-- name: SpacesWithStandInsOf :many
-- Across all Spaces: where stand-ins of this account are, whose deletion each of them forgets (specification 3.1).
select space_id::uuid as space_id
from nacho_spaces_with_stand_ins_of(@account_id::uuid);

-- name: ListStandInsOfAccount :many
-- The stand-ins of an account here that are not forgotten yet, in the order of their IDs.
select member_id
from external_members
where space_id = @space_id
  and peer_account_id = @account_id
  and not forgotten
order by member_id;

-- name: ListGoneAccounts :many
-- Which of these accounts are deleted or being deleted: no copy names them any more (specification 3.1).
select candidate::uuid as account_id
from unnest(@account_ids::uuid[]) as candidate
where not exists (select 1 from accounts a where a.id = candidate and a.deleted_at is null);

-- name: ForgetExternalMember :exec
-- The person a stand-in stands for has deleted their account: the stand-in keeps only what makes it the author of what
-- was written, as an anonymized member does (specification 3.1).
update memberships
set display_name = '',
    status       = 'removed',
    avatar_id    = null,
    updated_at   = now()
where space_id = @space_id
  and id = @id
  and kind = 'external';

-- name: ForgetExternalAccount :exec
update external_members
set peer_account_id = null,
    forgotten       = true
where space_id = @space_id
  and member_id = @member_id;

-- name: CreateMessageCopy :exec
insert into message_copies (space_id, message_id, conversation_id, peer_space_id, original_id)
values (@space_id, @message_id::uuid, @conversation_id, @peer_space_id, @original_id);

-- name: CreateMessageTombstone :exec
-- The original was deleted before it was copied: a copy that a job read before the deletion is not made after it. The
-- caller holds the lock of the conversation.
insert into message_copies (space_id, conversation_id, original_id, message_id, peer_space_id)
values (@space_id, @conversation_id, @original_id, null, @peer_space_id)
on conflict do nothing;

-- name: FillMessageTombstone :execrows
-- The placeholder of a deleted root that a reply needs takes the place of its tombstone.
update message_copies
set message_id = @message_id::uuid
where space_id = @space_id
  and conversation_id = @conversation_id
  and original_id = @original_id
  and message_id is null;

-- name: GetMessageCopy :one
-- Whether a message here is the copy of a message of another Space, and of which.
select peer_space_id, original_id
from message_copies
where space_id = @space_id
  and message_id = @message_id::uuid;

-- name: GetCopyOfOriginal :one
-- The copy of a message of the other Space in a conversation here; without message_id its tombstone.
select message_id
from message_copies
where space_id = @space_id
  and conversation_id = @conversation_id
  and original_id = @original_id;

-- name: RenamePeerSpace :exec
-- The name the other Space goes by now, on the link of one conversation; the caller holds the lock of the
-- conversation, as everybody who writes its link.
update shared_conversations
set peer_space_name = @name::text
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null
  and peer_space_name <> @name::text;

-- name: RelinkSharedConversation :execrows
-- The other side of a direct message is another conversation than expected: the link follows it and keeps when it
-- began.
update shared_conversations
set peer_conversation_id = @peer_conversation_id
where space_id = @space_id
  and conversation_id = @conversation_id
  and ended_at is null
  and peer_space_id = @peer_space_id
  and peer_conversation_id = @expected;

-- name: ExternalMemberVisible :one
-- Whether a reader who sees the whole Space sees this member: everybody, except an external member, whom only who sees
-- a conversation they belong to sees, a public channel or one of their own (specification 3.27). Like the member list.
-- A former one is only the author of what they wrote and is shown like a removed member.
select (m.kind <> 'external'
        or m.status = 'removed'
        or exists (select 1
                   from conversation_members theirs
                   join conversations c on c.space_id = theirs.space_id and c.id = theirs.conversation_id and c.deleted_at is null
                   where theirs.space_id = m.space_id
                     and theirs.member_id = m.id
                     and (c.kind = 'public'
                          or exists (select 1 from conversation_members mine
                                     where mine.space_id = theirs.space_id and mine.conversation_id = theirs.conversation_id
                                       and mine.member_id = @viewer_id))))::boolean
from memberships m
where m.space_id = @space_id
  and m.id = @member_id;

-- name: RemoveClosedChannelInvitations :one
-- Across all Spaces; the schema answers it through a function of its own.
select nacho_remove_closed_channel_invitations(@closed_before, @max_rows);
