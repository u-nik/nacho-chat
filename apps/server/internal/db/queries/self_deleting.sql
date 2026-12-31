-- name: CreateSelfDeletingMessage :one
-- The text of a message that was just stored without it. It ends after so many days, or with the period of the
-- conversation if that is shorter. A day has 24 hours.
insert into self_deleting_messages (space_id, message_id, body, readable_seconds, ends_at)
select m.space_id, m.id, @body, @readable_seconds,
       m.created_at + least(@longest_days::integer, p.days) * interval '24 hours'
from messages m
join conversation_periods p on p.space_id = m.space_id and p.conversation_id = m.conversation_id
where m.space_id = @space_id
  and m.id = @message_id
returning ends_at;

-- name: HasOtherPerson :one
-- Whether somebody belongs to the conversation, next to the member, who could open a self-deleting message.
select exists (select 1
               from conversation_members c
               join memberships p on p.space_id = c.space_id and p.id = c.member_id and p.kind = 'person' and p.status = 'active'
               where c.space_id = @space_id
                 and c.conversation_id = @conversation_id
                 and c.member_id <> @member_id);

-- name: ListSelfDeletingAmong :many
-- Which of the messages delete themselves. It leaves out the text: whoever shows messages has no use for it.
select message_id, readable_seconds, ends_at
from self_deleting_messages
where space_id = @space_id
  and message_id = any (@message_ids::uuid[]);

-- name: GetSelfDeletingText :one
-- What a self-deleting message says, for the server itself: whom it has to notify because the text names them. Whoever
-- reads it comes through GetSelfDeletingMessage.
select body
from self_deleting_messages
where space_id = @space_id
  and message_id = @message_id;

-- name: ListOwnSelfDeletingTexts :many
-- What the self-deleting messages of a member say, for their access request: as long as they read it themselves.
select s.message_id, s.body
from self_deleting_messages s
join messages m on m.space_id = s.space_id and m.id = s.message_id
where s.space_id = @space_id
  and s.message_id = any (@message_ids::uuid[])
  and m.author_id = @member_id
  and s.ends_at > clock_timestamp();

-- name: ListOwnOpeningsForExport :many
-- What a member has opened, a page at a time, for their access request.
select o.message_id, m.conversation_id, o.opened_at
from message_openings o
join messages m on m.space_id = o.space_id and m.id = o.message_id
where o.space_id = @space_id
  and o.member_id = @member_id
  and m.conversation_id = any (@conversation_ids::uuid[])
  and m.deleted_at is null
  and o.message_id > @after_message
order by o.message_id
limit @max_rows;

-- name: GetSelfDeletingMessage :one
-- A self-deleting message for a member who opens it: whether they may, and for how many seconds it is there at the
-- latest. The clock is that of the database, and of now rather than of the beginning of the transaction, which may have
-- waited for the message.
select s.body, s.readable_seconds,
       extract(epoch from s.ends_at - clock_timestamp())::double precision as seconds_left,
       exists (select 1
               from self_deleting_readers r
               where r.space_id = s.space_id
                 and r.message_id = s.message_id
                 and r.member_id = @member_id) as may_open
from self_deleting_messages s
where s.space_id = @space_id
  and s.message_id = @message_id;

-- name: OpenMessage :one
-- The first opening of a member starts their time; no row if they have opened the message before.
insert into message_openings (space_id, message_id, member_id)
values (@space_id, @message_id, @member_id)
on conflict do nothing
returning opened_at;

-- name: GetOpeningSecondsLeft :one
-- For how long a member still reads a message they have opened, negative once their time is over.
select extract(epoch from least(o.opened_at + s.readable_seconds * interval '1 second', s.ends_at) - clock_timestamp())::double precision as seconds_left
from message_openings o
join self_deleting_messages s on s.space_id = o.space_id and s.message_id = o.message_id
where o.space_id = @space_id
  and o.message_id = @message_id
  and o.member_id = @member_id;

-- name: ListOpenings :many
-- What a member has opened in the conversations they belong to, the latest first, with how long they still read it.
select o.message_id, o.opened_at,
       extract(epoch from least(o.opened_at + s.readable_seconds * interval '1 second', s.ends_at) - clock_timestamp())::double precision as seconds_left
from message_openings o
join self_deleting_messages s on s.space_id = o.space_id and s.message_id = o.message_id
join messages m on m.space_id = o.space_id and m.id = o.message_id and m.deleted_at is null
join conversation_members c on c.space_id = m.space_id and c.conversation_id = m.conversation_id and c.member_id = o.member_id
where o.space_id = @space_id
  and o.member_id = @member_id
  and (o.opened_at, o.message_id) < (@before_at::timestamptz, @before_id::uuid)
order by o.opened_at desc, o.message_id desc
limit @max_rows;

-- name: CountOpenings :one
-- How many have opened a message, of how many who may or have. Whoever left after opening it counts in both.
select (select count(*)
        from message_openings o
        where o.space_id = @space_id
          and o.message_id = @message_id)::integer as opened,
       (select count(*)
        from (select r.member_id
              from self_deleting_readers r
              where r.space_id = @space_id
                and r.message_id = @message_id
              union
              select o.member_id
              from message_openings o
              where o.space_id = @space_id
                and o.message_id = @message_id) every)::integer as readers;

-- name: GetSelfDeletingEnd :one
-- Whether a self-deleting message has had its time: it ends at the latest, or somebody has opened it and nobody is left
-- who may still open or read it. A pod of the previous release deletes the message and leaves the text: that has had its
-- time too. seconds_early is for how long the job that asks has come before its moment.
select m.conversation_id,
       (date_part('epoch', @due::timestamptz) - date_part('epoch', clock_timestamp()))::double precision as seconds_early,
       (m.deleted_at is not null
        or s.ends_at <= clock_timestamp()
        or (exists (select 1
                    from message_openings o
                    where o.space_id = s.space_id
                      and o.message_id = s.message_id)
            and not exists (select 1
                            from self_deleting_readers r
                            where r.space_id = s.space_id
                              and r.message_id = s.message_id
                              and (r.opened_at is null or r.readable_until > clock_timestamp()))))::boolean as is_over
from self_deleting_messages s
join messages m on m.space_id = s.space_id and m.id = s.message_id
where s.space_id = @space_id
  and s.message_id = @message_id;

-- name: DeleteSelfDeletingMessage :exec
-- The text goes, and with it who has opened it. The message is held.
delete from self_deleting_messages
where space_id = @space_id
  and message_id = @message_id;

-- name: SelfDeletingDelay :one
select nacho_self_deleting_delay()::double precision as seconds;
