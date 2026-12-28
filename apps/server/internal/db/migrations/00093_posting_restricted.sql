-- +goose Up

-- A channel in which only certain people may post (specification 3.5), and whether that goes for the answers in its
-- threads too. A pod of the previous release knows neither and lets everybody post until it is replaced.
alter table conversations
    add column posting_restricted boolean not null default false,
    add column replies_restricted boolean not null default false;

-- Who is named to post there: a part of belonging to the channel, so the name goes with whoever leaves. It stays while
-- everybody may post, and counts again once the channel is restricted again.
alter table conversation_members add column may_post boolean not null default false;

-- A scheduled message can fail for it. Every row there is satisfies the wider check: `not valid` spares the scan under the
-- lock, and every row written from now on is checked.
alter table scheduled_messages
    drop constraint if exists scheduled_messages_failure_check,
    add constraint scheduled_messages_failure_check check (failure in ('not_member', 'no_access', 'archived',
        'mention_not_allowed', 'posting_restricted', 'thread_gone', 'invalid', 'error')) not valid;

-- As before, and nothing for a channel in which only certain people may post: it is not shared with another Space, so an
-- invitation that was open when it was restricted opens nothing while it is.
-- +goose StatementBegin
create or replace function nacho_channel_invitation(presented bytea)
    returns table (space_id uuid, invitation_id uuid, conversation_id uuid, space_name text, space_icon text,
                   channel_name text, expires_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select i.space_id, i.id, i.conversation_id, s.name, s.icon, c.name, i.expires_at
        from channel_invitations i
        join spaces s on s.id = i.space_id and s.deleted_at is null
        join conversations c on c.space_id = i.space_id and c.id = i.conversation_id
        where i.token_hash = presented
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
          and c.kind in ('public', 'private')
          and c.archived_at is null
          and c.deleted_at is null
          and not c.is_main
          and not c.posting_restricted
          and not exists (select 1 from shared_conversations l
                          where l.space_id = i.space_id and l.conversation_id = i.conversation_id
                            and l.ended_at is null)
    $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
create or replace function nacho_channel_invitation(presented bytea)
    returns table (space_id uuid, invitation_id uuid, conversation_id uuid, space_name text, space_icon text,
                   channel_name text, expires_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select i.space_id, i.id, i.conversation_id, s.name, s.icon, c.name, i.expires_at
        from channel_invitations i
        join spaces s on s.id = i.space_id and s.deleted_at is null
        join conversations c on c.space_id = i.space_id and c.id = i.conversation_id
        where i.token_hash = presented
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
          and c.kind in ('public', 'private')
          and c.archived_at is null
          and c.deleted_at is null
          and not c.is_main
          and not exists (select 1 from shared_conversations l
                          where l.space_id = i.space_id and l.conversation_id = i.conversation_id
                            and l.ended_at is null)
    $$;
-- +goose StatementEnd
update scheduled_messages set failure = 'no_access' where failure = 'posting_restricted';
alter table scheduled_messages
    drop constraint if exists scheduled_messages_failure_check,
    add constraint scheduled_messages_failure_check check (failure in ('not_member', 'no_access', 'archived',
        'mention_not_allowed', 'thread_gone', 'invalid', 'error')) not valid;
alter table conversation_members drop column may_post;
alter table conversations
    drop column replies_restricted,
    drop column posting_restricted;
