-- name: CreateConversation :one
insert into conversations (space_id, id, kind, name, topic, description, is_default, is_main, dm_key, created_by)
values (@space_id, @id, @kind, @name, @topic, @description, @is_default, @is_main, @dm_key, @created_by)
returning *;

-- name: GetConversation :one
select *
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is null;

-- name: GetChannelByName :one
-- Channel names are unique per Space and lowercase.
select *
from conversations
where space_id = @space_id
  and name = @name::text
  and deleted_at is null;

-- name: LockConversation :one
select *
from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is null
for update;

-- name: GetConversationByDMKey :one
select *
from conversations
where space_id = @space_id
  and dm_key = @dm_key;

-- name: GetMainConversation :one
select *
from conversations
where space_id = @space_id
  and is_main
for update;

-- name: LockMainAndChannel :many
-- The main channel and the channel that replaces it, locked in a fixed order: as everywhere a transaction
-- locks more than one conversation.
select id
from conversations
where space_id = @space_id
  and (is_main or id = @id)
  and deleted_at is null
order by id
for update;

-- name: ListDefaultConversations :many
-- The default channels of a Space; there are few, and whoever joins is added to all of them.
select id, last_seq
from conversations
where space_id = @space_id
  and is_default
order by id
for update;

-- name: UpdateConversation :one
update conversations
set name        = @name,
    topic       = @topic,
    description = @description,
    kind        = @kind,
    is_default  = @is_default,
    is_main     = @is_main,
    archived_at = @archived_at,
    posting_restricted = @posting_restricted,
    replies_restricted = @replies_restricted,
    version     = version + 1,
    updated_at  = now()
where space_id = @space_id
  and id = @id
returning *;

-- name: MarkConversationDeleted :exec
update conversations
set deleted_at = now(),
    updated_at = now()
where space_id = @space_id
  and id = @id;

-- name: PurgeConversation :execrows
-- Removes a deleted channel for good; memberships and messages go with it.
delete from conversations
where space_id = @space_id
  and id = @id
  and deleted_at is not null;

-- name: AdjustConversationMemberCount :exec
update conversations
set member_count = member_count + @delta
where space_id = @space_id
  and id = @id;

-- name: ListConversationsOfMember :many
-- The conversations the member belongs to, with their read state; after_id is the last entry of the previous
-- page.
select sqlc.embed(c), cm.last_read_seq, cm.joined_at, cm.notification_level, cm.may_post, cm.favorite
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and c.deleted_at is null
  and c.id > @after_id
order by c.id
limit @max_rows;

-- name: ListDirectConversations :many
-- The direct messages of the member, the one in which something was said last first, each with the newest message of its
-- history that is not deleted; without one (message_id all zeros) it stands at the time it was created. Of the replies in
-- threads, the history holds those that were also sent to the conversation. before_at and before_id are the last entry of
-- the previous page. until holds the pages of one walk together: what is said after its first page moves no conversation
-- past those that follow. Each half of a history reads its own index from the end, no further than to the first message
-- that is there.
select d.conversation_id, d.at::timestamptz as at,
       coalesce(d.message_id, '00000000-0000-0000-0000-000000000000')::uuid as message_id
from (
    select c.id as conversation_id, coalesce(newest.created_at, c.created_at) as at, newest.id as message_id
    from conversation_members cm
    join conversations c
      on c.space_id = cm.space_id and c.id = cm.conversation_id
     and c.kind in ('dm', 'group_dm')
     and c.deleted_at is null
    left join lateral (
        select p.id, p.created_at
        from (
            (select h.id, h.created_at, h.seq as place
             from messages h
             where h.space_id = c.space_id
               and h.conversation_id = c.id
               and h.thread_root_id is null
               and h.deleted_at is null
               and h.created_at <= @until::timestamptz
             order by h.seq desc
             limit 1)
            union all
            (select r.id, r.created_at, r.conversation_seq as place
             from messages r
             where r.space_id = c.space_id
               and r.conversation_id = c.id
               and r.conversation_seq is not null
               and r.deleted_at is null
               and r.created_at <= @until::timestamptz
             order by r.conversation_seq desc
             limit 1)
        ) p
        order by p.place desc
        limit 1
    ) newest on true
    where cm.space_id = @space_id
      and cm.member_id = @member_id
) d
where (d.at, d.conversation_id) < (@before_at::timestamptz, @before_id::uuid)
order by d.at desc, d.conversation_id desc
limit @max_rows;

-- name: ListConversationIDsOfMember :many
-- The conversations a member belongs to, as IDs: what the connections of a bot listen to.
select cm.conversation_id
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and c.deleted_at is null
order by cm.conversation_id
limit @max_rows;

-- name: ListPublicChannels :many
-- All public channels of a Space by name, including archived ones; with the read state where the member
-- belongs. A non-empty `channel_ids` narrows them to those IDs, `joined_only` to those the member belongs
-- to (a bot's view).
select sqlc.embed(c), cm.last_read_seq, cm.joined_at, cm.notification_level, cm.may_post, cm.favorite
from conversations c
left join conversation_members cm
       on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id
where c.space_id = @space_id
  and c.kind = 'public'
  and c.deleted_at is null
  and (@search::text = '' or position(@search::text in c.name) > 0)
  and (coalesce(cardinality(@channel_ids::uuid[]), 0) = 0 or c.id = any(@channel_ids::uuid[]))
  and (not @joined_only::boolean or cm.member_id is not null)
  and (c.name collate name_order, c.id) > (@after_name::text, @after_id::uuid)
order by c.name collate name_order, c.id
limit @max_rows;

-- name: GetConversationMember :one
select last_read_seq, joined_at, notification_level, may_post, favorite
from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: AddConversationMember :execrows
insert into conversation_members (space_id, conversation_id, member_id, last_read_seq)
values (@space_id, @conversation_id, @member_id, @last_read_seq)
on conflict do nothing;

-- name: AddActiveMembersToConversation :execrows
-- All people of the Space who do not belong to the channel yet; they start with the current state as read. A
-- bot joins only where somebody adds it, the main channel included (specification 3.22). Guests are not among
-- them either: they belong only to what they are put into one by one (specification 3.5).
insert into conversation_members (space_id, conversation_id, member_id, last_read_seq)
select m.space_id, @conversation_id, m.id, @last_read_seq
from memberships m
where m.space_id = @space_id
  and m.status in ('active', 'deactivated')
  and m.kind = 'person'
  and m.role <> 'guest'
on conflict do nothing;

-- name: SetMayPost :execrows
-- Names a member of a channel among those who may post there, or takes the name back; no row where it stands so already.
update conversation_members
set may_post = @may_post
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id
  and may_post <> @may_post;

-- name: SetFavorite :execrows
-- Gives the conversation the member's star, or takes it back.
update conversation_members
set favorite = @favorite
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: ListPostingRestrictedAmong :many
-- For each of the given channels in which only certain people may post: whether the member is named there.
select coalesce(cm.may_post, false)::boolean as may_post
from conversations c
left join conversation_members cm
       on cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id
where c.space_id = @space_id
  and c.id = any (@ids::uuid[])
  and c.posting_restricted
  and c.deleted_at is null
order by c.id;

-- name: RemoveConversationMember :execrows
delete from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: ListChannelsOfMember :many
-- The channels of a member, deleted ones that wait for their purge included: what leaving the Space takes them out of.
select c.id
from conversations c
join conversation_members cm on cm.space_id = c.space_id and cm.conversation_id = c.id
where c.space_id = @space_id
  and cm.member_id = @member_id
  and c.kind in ('public', 'private');

-- name: LockConversations :exec
-- Several conversations, locked in the order of their ID: whoever is writing there right now finishes first.
select id
from conversations
where space_id = @space_id
  and id = any (@ids::uuid[])
order by id
for update;

-- name: RemoveMemberFromChannels :many
-- Whoever leaves the Space leaves their channels; direct messages keep their participants, but not the star the member
-- gave them. Both in one statement, which locks the rows in one order before it writes any.
with held as (
    select cm.conversation_id, c.kind
    from conversation_members cm
    join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
    where cm.space_id = @space_id
      and cm.member_id = @member_id
      and (c.kind in ('public', 'private') or cm.favorite)
    order by cm.conversation_id
    for update of cm),
unstarred as (
    update conversation_members u
    set favorite = false
    from held h
    where u.space_id = @space_id
      and u.member_id = @member_id
      and u.conversation_id = h.conversation_id
      and h.kind not in ('public', 'private'))
delete from conversation_members d
using held h
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.conversation_id = h.conversation_id
  and h.kind in ('public', 'private')
returning d.conversation_id;

-- name: DecrementConversationMemberCounts :many
update conversations
set member_count = member_count - 1
where space_id = @space_id
  and id = any (@ids::uuid[])
returning id, kind, member_count, deleted_at;

-- name: ListConversationMembers :many
-- The members of a conversation by the name they appear under, with their role in the Space, and the name of the one the
-- Space made. may_post says who is named to
-- post there; posters_only narrows the list to those and to whoever may post without being named: everybody with one of
-- these built-in roles, and whoever has a role of the Space with the permission (authz.Member.CanPost, authz.RolesWith).
select m.id, m.status, m.role, m.role_id, sr.name as role_name, cm.joined_at, cm.may_post, m.kind, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated,
       lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order)::text as sort_name
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where cm.space_id = @space_id
  and cm.conversation_id = @conversation_id
  and (not @posters_only::boolean or cm.may_post
       or case when m.role = 'member' and m.role_id is not null then @posting_permission::text = any (sr.permissions)
               else m.role = any (@posting_roles::text[]) end)
  and (lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id) > (@after_name::text, @after_id::uuid)
order by lower(coalesce(nullif(m.display_name, ''), a.name, '') collate name_order), m.id
limit @max_rows;

-- name: ListParticipants :many
-- The participants of direct messages: at most eight per conversation.
select cm.conversation_id, m.id, m.status, m.kind, m.role, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated
from conversation_members cm
join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
left join accounts a on a.id = m.account_id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
where cm.space_id = @space_id
  and cm.conversation_id = any (@conversation_ids::uuid[])
order by cm.conversation_id, m.id;

-- name: GetMemberRef :one
select m.id, m.status, m.role, m.role_id, sr.name as role_name, m.kind, coalesce(m.avatar_id, a.avatar_id) as avatar_id,
       coalesce(nullif(m.display_name, ''), a.name, '')::text as name, m.external_space,
       m.custom_status_emoji, m.custom_status_text, m.custom_status_until,
       ce.id as status_emoji_id, ce.name as status_emoji_name, ce.image_id as status_emoji_image,
       (ce.animation is not null)::boolean as status_emoji_animated
from memberships m
left join accounts a on a.id = m.account_id
left join custom_emoji ce on ce.space_id = m.space_id and ce.id = m.custom_status_emoji_id and ce.removed_at is null
left join space_roles sr on sr.space_id = m.space_id and sr.id = m.role_id
where m.space_id = @space_id
  and m.id = @id;

-- name: CountActiveMembersIn :one
-- How many of the given members are active in the Space.
select count(*)
from memberships
where space_id = @space_id
  and id = any (@ids::uuid[])
  and status = 'active';

-- name: SetLastReadSeq :exec
update conversation_members
set last_read_seq = @last_read_seq
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id;

-- name: AdvanceLastReadSeq :one
-- The member had the conversation up to this message in view; whoever has read further by now keeps that.
update conversation_members
set last_read_seq = greatest(last_read_seq, @last_read_seq::bigint)
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id
returning last_read_seq;

-- name: ListReadPositions :many
-- How far the member has read the conversations they belong to, and how far these reach: all of the Space, or with
-- conversation_ids those of them that are among these. Everybody is past what stood up to expired_seq.
select c.id, c.last_seq, greatest(cm.last_read_seq, c.expired_seq)::bigint as last_read_seq
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id and c.deleted_at is null
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and (@everything::boolean or cm.conversation_id = any (@conversation_ids::uuid[]))
order by c.id;

-- name: ReadConversations :exec
-- The member has read each of these conversations up to the number at the same place of last_seqs; whoever has read
-- further by now keeps that.
update conversation_members d
set last_read_seq = target.last_seq
from (select l.conversation_id, t.last_seq
      from conversation_members l
      join (select unnest(@conversation_ids::uuid[]) as id, unnest(@last_seqs::bigint[]) as last_seq) t
           on t.id = l.conversation_id
      where l.space_id = @space_id
        and l.member_id = @member_id
        and l.last_read_seq < t.last_seq
      order by l.conversation_id
      for no key update of l) target
where d.space_id = @space_id
  and d.member_id = @member_id
  and d.conversation_id = target.conversation_id;

-- name: PassOwnMessage :exec
-- As PassOwnReply, for a message in the conversation itself; what stood up to expired_seq is gone.
update conversation_members
set last_read_seq = @seq
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = @member_id
  and greatest(last_read_seq, @expired_seq::bigint) + 1 = @seq;

-- name: ListOwnConversations :many
-- Across all Spaces of the account of the transaction: memberships and conversations (5.5). realtime reads
-- from it which events a connection gets; max_rows is the upper limit from which it warns.
select space_id, member_id, conversation_id
from own_conversations
order by space_id, conversation_id
limit @max_rows;

-- name: ListUnreadBySpace :many
-- Unread counts per Space of the account of the transaction: at most as many rows as an account has Spaces.
-- mentions counts the unread messages that mention the member, threads the threads it follows that have
-- something unread, muted the conversations it has muted: their unread messages are in neither unread nor
-- threads.
select o.space_id, sum(o.unread)::bigint as unread, sum(o.mentions)::bigint as mentions,
       coalesce((select t.unread from own_threads t where t.space_id = o.space_id), 0)::bigint as threads,
       (count(*) filter (where o.muted))::bigint as muted
from own_conversations o
group by o.space_id
order by o.space_id;

-- name: CountChannels :one
-- The channels of the Space that are not deleted, including archived ones and those an import is writing: for the limit
-- per Space.
select count(*)
from conversations
where space_id = @space_id
  and kind in ('public', 'private')
  and (deleted_at is null or importing);

-- name: CountGuestsIn :many
-- How many guests belong to each of the given conversations; a conversation without any is missing. The
-- guests of a Space are few, so the count starts from them.
select cm.conversation_id, count(*)::integer as guests
from memberships m
join conversation_members cm on cm.space_id = m.space_id and cm.member_id = m.id
where m.space_id = @space_id
  and m.role = 'guest'
  and cm.conversation_id = any (@conversation_ids::uuid[])
group by cm.conversation_id;

-- name: ListGuestsOfConversation :many
-- The active guests of a conversation: what the whole Space hears about a public channel reaches them on
-- their own subject (specification 5.8). max_rows bounds it.
select m.id
from memberships m
join conversation_members cm on cm.space_id = m.space_id and cm.member_id = m.id
where m.space_id = @space_id
  and m.role = 'guest'
  and m.status = 'active'
  and cm.conversation_id = @conversation_id
order by m.id
limit @max_rows;

-- name: ListChannelsForInvitation :many
-- The channels among ids that a guest invitation may name: channels that are not deleted, with what decides
-- whether the inviting member may name them. member says whether member_id belongs to the channel.
select c.id, c.kind, c.is_main, c.archived_at,
       exists (select 1 from conversation_members cm
               where cm.space_id = c.space_id and cm.conversation_id = c.id and cm.member_id = @member_id) as member
from conversations c
where c.space_id = @space_id
  and c.id = any (@ids::uuid[])
  and c.kind in ('public', 'private')
  and c.deleted_at is null
order by c.id;

-- name: LockChannelsOfNewcomer :many
-- The channels that whoever comes through an invitation may be put into: the default channels of the Space and those
-- the invitation names, locked in one go in the order of their IDs, before the invitation and the member are
-- (AGENTS.md). invited says which of them a guest joins: no deleted, no archived one and not the main channel.
select c.id, c.kind, c.last_seq,
       (i.conversation_id is not null and c.deleted_at is null and c.archived_at is null and not c.is_main)::boolean as invited
from conversations c
left join invitation_channels i
  on i.space_id = c.space_id and i.conversation_id = c.id and i.invitation_id = @invitation_id
where c.space_id = @space_id
  and (c.is_default or i.conversation_id is not null)
order by c.id
for update of c;

-- name: ListMembersAmong :many
-- Which of the given members belong to the conversation.
select member_id
from conversation_members
where space_id = @space_id
  and conversation_id = @conversation_id
  and member_id = any (@ids::uuid[]);

-- name: ListPrivateChannelsOutside :many
-- The private channels of a Space that the member does not belong to, by name, for its owners (3.5): what
-- they need to judge whether a channel is still in use, and nothing of what was said there or by whom.
-- member_count counts everybody in it, active_member_count the people among them who are active in the
-- Space: a bot alone keeps no channel in use (3.22);
-- last_message_at is when the newest message of its history was written. This query, LockPrivateChannelOutside
-- and CountPrivateChannelsLeftBehind make up the owners' cleanup of private channels; a test in
-- internal/tenant pins who calls them.
select c.id, c.name::text as name, c.created_at, c.member_count, c.version,
       c.retention_own, c.retention_days, c.retention_before_days, c.retention_from,
       (select count(*)
        from conversation_members cm
        join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
        where cm.space_id = c.space_id
          and cm.conversation_id = c.id
          and m.status = 'active'
          and m.kind = 'person')::integer as active_member_count,
       newest.created_at as last_message_at
from conversations c
left join messages newest
       on newest.space_id = c.space_id
      and newest.id = coalesce((select h.id
                                from messages h
                                where h.space_id = c.space_id
                                  and h.conversation_id = c.id
                                  and h.thread_root_id is null
                                  and h.seq = c.last_seq),
                               -- A reply that was also sent to the conversation.
                               (select r.id
                                from messages r
                                where r.space_id = c.space_id
                                  and r.conversation_id = c.id
                                  and r.conversation_seq = c.last_seq))
where c.space_id = @space_id
  and c.kind = 'private'
  and c.deleted_at is null
  and not exists (select 1
                  from conversation_members own
                  where own.space_id = c.space_id
                    and own.conversation_id = c.id
                    and own.member_id = @member_id)
  and (c.name collate name_order, c.id) > (@after_name::text, @after_id::uuid)
order by c.name collate name_order, c.id
limit @max_rows;

-- name: LockPrivateChannelOutside :one
-- A private channel the member does not belong to, locked for its deletion by an owner (3.5), with how many
-- people among its members are active in the Space. Nothing else of it is read.
select c.id,
       (select count(*)
        from conversation_members cm
        join memberships m on m.space_id = cm.space_id and m.id = cm.member_id
        where cm.space_id = c.space_id
          and cm.conversation_id = c.id
          and m.status = 'active'
          and m.kind = 'person')::integer as active_member_count
from conversations c
where c.space_id = @space_id
  and c.id = @id
  and c.kind = 'private'
  and c.deleted_at is null
  and not exists (select 1
                  from conversation_members own
                  where own.space_id = c.space_id
                    and own.conversation_id = c.id
                    and own.member_id = @member_id)
for update of c;

-- name: CountPrivateChannelsLeftBehind :one
-- Of the private channels the member belongs to: in how many nobody else of the Space is, which their removal deletes
-- (the people of another Space it is shared with do not count, 3.27),
-- and in how many no other person is active in the Space, which their deactivation leaves without an
-- active member (3.5; a bot does not count, 3.22). Numbers only, for whoever is about to remove or deactivate them, and for the member before
-- leaving.
select (count(*) filter (where (select count(*)
                                  from conversation_members own
                                  join memberships m on m.space_id = own.space_id and m.id = own.member_id
                                  where own.space_id = c.space_id
                                    and own.conversation_id = c.id
                                    and m.kind <> 'external') = 1))::integer as only_member,
       (count(*) filter (where not exists (
           select 1
           from conversation_members other
           join memberships m on m.space_id = other.space_id and m.id = other.member_id
           where other.space_id = c.space_id
             and other.conversation_id = c.id
             and other.member_id <> @member_id
             and m.status = 'active'
             and m.kind = 'person')))::integer as only_active_member
from conversation_members cm
join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
where cm.space_id = @space_id
  and cm.member_id = @member_id
  and c.kind = 'private'
  and c.deleted_at is null;
