-- +goose Up

-- Wie viel die Dateien eines Space zusammen belegen dürfen, in Bytes (Vorgabe 5 GiB; später vom Plan abhängig).
alter table spaces add column file_quota bigint not null default 5368709120 check (file_quota >= 0);

-- Eine hochgeladene Datei. Sie wird für eine Konversation angemeldet und hängt, sobald gesendet, an einer
-- Nachricht dort (message_id, position). object_key ist ihr Platz im Objektspeicher, unter dem Präfix des
-- Space und einem zufälligen Namen; media_type ist, was der Server am Anfang der Datei erkannt hat, nicht,
-- was der Browser behauptet. Der Status folgt dem Ablauf in 5.10 der Spezifikation: hochladen, wird geprüft,
-- freigegeben oder blockiert; unscanned kennzeichnet eine Datei, die freigegeben ist, ohne dass der Scanner
-- sie lesen konnte. width und height stehen an einem Bild, das sich lesen ließ, die Angaben zum Vorschaubild,
-- sobald es eines gibt. Eine gelöschte Datei trägt deleted_at: Sie zählt nicht mehr und ist nicht mehr
-- abrufbar; ihr Objekt und ihre Zeile entfernt ein Job 30 Tage später. Deshalb überlebt die Zeile ihre
-- Nachricht und ihre Konversation: Die Verweise darauf werden leer, wenn diese endgültig gehen (position
-- bleibt dabei stehen und bedeutet dann nichts mehr).
create table files (
    space_id         uuid        not null references spaces (id) on delete cascade,
    id               uuid        not null,
    conversation_id  uuid,
    uploader_id      uuid        not null,
    name             text        not null,
    size             bigint      not null check (size > 0),
    media_type       text        not null default 'application/octet-stream',
    object_key       text        not null unique,
    status           text        not null default 'uploading' check (status in ('uploading', 'scanning', 'released', 'blocked')),
    unscanned        boolean     not null default false,
    width            integer,
    height           integer,
    thumbnail_key    text,
    thumbnail_width  integer,
    thumbnail_height integer,
    message_id       uuid,
    position         integer,
    deleted_at       timestamptz,
    created_at       timestamptz not null default now(),
    primary key (space_id, id),
    foreign key (space_id, conversation_id) references conversations (space_id, id) on delete set null (conversation_id),
    foreign key (space_id, uploader_id) references memberships (space_id, id),
    foreign key (space_id, message_id) references messages (space_id, id) on delete set null (message_id)
);

create index files_message_idx on files (space_id, message_id, position) where message_id is not null and deleted_at is null;
create index files_conversation_idx on files (space_id, conversation_id) where deleted_at is null;
-- Für die Aufräum-Jobs: was nie gesendet wurde, und was gelöscht ist.
create index files_unsent_idx on files (created_at) where message_id is null and deleted_at is null;
create index files_deleted_idx on files (deleted_at) where deleted_at is not null;

alter table files enable row level security;

create policy files_select on files for select
    using (space_id = nacho_space());
create policy files_insert on files for insert
    with check (space_id = nacho_space());
create policy files_update on files for update
    using (space_id = nacho_space()) with check (space_id = nacho_space());
-- Endgültig entfernen lässt sich nur, was als gelöscht markiert ist.
create policy files_delete on files for delete
    using (space_id = nacho_space() and deleted_at is not null);

grant select, insert, update, delete on files to nacho_app;

-- Dateien als gelöscht markieren, die angemeldet oder hochgeladen, aber nie gesendet wurden. Die Funktion
-- läuft über alle Spaces und sperrt keinen: Zeilen, die jemand hält (eine Nachricht wird gerade gesendet),
-- übergeht sie, und was sie markiert, erfüllt die Bedingung auch noch, nachdem sie die Zeile gesperrt hat.
-- +goose StatementBegin
create function nacho_abandon_files(created_before timestamptz, max_rows integer) returns integer
    language sql security definer
    set search_path = public, pg_temp
    as $$
        with unsent as (
            select space_id, id
            from files
            where message_id is null and deleted_at is null and created_at < created_before
            limit max_rows
            for update skip locked),
        marked as (
            update files f
            set deleted_at = now()
            from unsent
            where f.space_id = unsent.space_id and f.id = unsent.id
            returning 1)
        select count(*)::integer from marked
    $$;
-- +goose StatementEnd

-- Spaces mit Dateien, die vor deleted_before gelöscht wurden; worker entfernt deren Objekte und Zeilen
-- danach je Space.
-- +goose StatementBegin
create function nacho_spaces_with_files_to_remove(deleted_before timestamptz, max_rows integer) returns setof uuid
    language sql stable security definer
    set search_path = public, pg_temp
    as $$ select distinct space_id from files where deleted_at < deleted_before limit max_rows $$;
-- +goose StatementEnd

revoke all on function nacho_abandon_files(timestamptz, integer) from public;
revoke all on function nacho_spaces_with_files_to_remove(timestamptz, integer) from public;
grant execute on function nacho_abandon_files(timestamptz, integer) to nacho_app;
grant execute on function nacho_spaces_with_files_to_remove(timestamptz, integer) to nacho_app;

-- +goose Down
drop function nacho_spaces_with_files_to_remove(timestamptz, integer);
drop function nacho_abandon_files(timestamptz, integer);
drop table files;
alter table spaces drop column file_quota;
