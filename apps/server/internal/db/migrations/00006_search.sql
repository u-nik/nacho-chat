-- +goose Up

-- Die Sprache, in der die Suche eines Space Wörter auf ihren Stamm bringt (Spezifikation 5.11).
alter table spaces add column search_language text not null default 'de' check (search_language in ('de', 'en'));

-- Die Konfiguration der Volltextsuche zu einer Suchsprache. Index und Anfrage nehmen beide diese Funktion:
-- Ein Wort findet nur, wer es auf denselben Stamm bringt wie der Index.
-- +goose StatementBegin
create function nacho_search_config(language text) returns regconfig
    language sql immutable parallel safe
    as $$ select case language when 'en' then 'pg_catalog.english'::regconfig else 'pg_catalog.german'::regconfig end $$;
-- +goose StatementEnd

-- Der Suchindex: je Nachricht, die nicht gelöscht ist, die Wörter ihres Textes und die Namen ihrer Dateien,
-- in der Suchsprache des Space. Er steht neben den Nachrichten, nicht in ihrer Zeile: Der Verlauf liest ihn
-- nie mit, und er lässt sich jederzeit aus den Nachrichten neu aufbauen. Die Anwendung schreibt ihn in der
-- Transaktion, die eine Nachricht speichert oder ändert.
create table message_search (
    space_id   uuid     not null references spaces (id) on delete cascade,
    message_id uuid     not null,
    search     tsvector not null,
    primary key (space_id, message_id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete cascade
);

create index message_search_idx on message_search using gin (search);

alter table message_search enable row level security;

create policy message_search_select on message_search for select
    using (space_id = nacho_space());
create policy message_search_insert on message_search for insert
    with check (space_id = nacho_space());
create policy message_search_update on message_search for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
create policy message_search_delete on message_search for delete
    using (space_id = nacho_space());

grant select, insert, update, delete on message_search to nacho_app;

-- Ob die Nachricht im Suchindex steht. Was es vor dieser Migration gab und was ein Pod des vorigen Release
-- während des Rollouts speichert, steht noch nicht darin: Ein Job trägt es nach (Migrationen bleiben kurz).
-- Der Index hält nur, was noch aussteht, und ist danach leer.
alter table messages add column search_indexed boolean not null default false;
create index messages_unindexed_idx on messages (space_id) where not search_indexed and deleted_at is null;

-- Spaces mit Nachrichten, die noch nicht im Suchindex stehen; worker trägt sie danach je Space nach.
-- +goose StatementBegin
create function nacho_spaces_to_index(max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from messages where not search_indexed and deleted_at is null limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_spaces_to_index(integer) from public;
grant execute on function nacho_spaces_to_index(integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_to_index(integer);
drop index messages_unindexed_idx;
alter table messages drop column search_indexed;
drop table message_search;
drop function nacho_search_config(text);
alter table spaces drop column search_language;
