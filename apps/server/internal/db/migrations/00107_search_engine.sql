-- +goose Up

-- What the installation knows of the index its search engine keeps next to message_search (specification 5.11): one row,
-- because one index holds every Space. It is no tenant data: it says which index there is and how far it is written.
create table search_engine (
    only_row       boolean     primary key default true check (only_row),
    -- The index every change of a message is written to; null while nobody keeps one. As long as it is set, whoever
    -- changes a message queues the job that writes it there, also a pod that knows of no search engine itself.
    index_name     text,
    -- The layout of its documents, a number of the application.
    layout         integer     not null default 0,
    -- Whether everything from before is in it as well: only then is it asked.
    complete       boolean     not null default false,
    -- How far the messages from before are written: in the order of the Spaces, and in each in that of the messages.
    after_space    uuid        not null default '00000000-0000-0000-0000-000000000000',
    after_message  uuid        not null default '00000000-0000-0000-0000-000000000000',
    -- Counts the looks at the index. The index notes the same number, so a database or an index that came back from an
    -- earlier time does not go unnoticed.
    looks          bigint      not null default 0,
    looked_at      timestamptz not null default now(),
    progressed_at  timestamptz not null default now(),
    -- Nobody begins an index before this. The pods of the previous release know nothing of it: what they still store while
    -- they are being replaced would be missing. A new installation has none of them.
    earliest       timestamptz not null
);

insert into search_engine (earliest)
select case when exists (select from spaces) then now() + interval '15 minutes' else now() end;

grant select, update on search_engine to nacho_app;

-- Every Space there is, deleted ones included, in the order of their ID: whoever writes the index anew goes through all
-- of them.
-- +goose StatementBegin
create function nacho_spaces_after(after_id uuid, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select id from spaces where id > after_id order by id limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_spaces_after(uuid, integer) from public;
grant execute on function nacho_spaces_after(uuid, integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_after(uuid, integer);
drop table search_engine;
