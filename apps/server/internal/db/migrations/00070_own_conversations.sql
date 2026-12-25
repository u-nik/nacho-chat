-- +goose Up

-- Every person of a Space has a direct conversation with nobody but themselves in it (specification 3.6). The
-- application creates it when somebody enters a Space; whoever is in one already gets theirs here. Whoever was removed
-- gets it when they come back, and a bot has none. dm_key is what directKey in internal/chat makes of a single
-- participant. Pods of the previous release show such a conversation like any other direct message.
with own as (
    insert into conversations (space_id, id, kind, dm_key, created_by, member_count)
    select m.space_id, gen_random_uuid(), 'dm', encode(sha256(uuid_send(m.id)), 'hex'), m.id, 1
    from memberships m
    where m.kind = 'person'
      and m.status in ('active', 'deactivated')
    on conflict do nothing
    returning space_id, id, created_by
)
insert into conversation_members (space_id, conversation_id, member_id)
select space_id, id, created_by
from own;

-- +goose Down

-- The conversations stay: they may hold messages by now, and a release before this one shows them as they are.
select 1;
