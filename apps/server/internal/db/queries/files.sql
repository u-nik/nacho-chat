-- name: LockFileQuota :exec
-- Stellt das Anmelden von Dateien eines Space in eine Reihe, damit zwei gleichzeitige Anmeldungen das
-- Kontingent nicht gemeinsam überschreiten. Die Sperre gehört zu nichts anderem und endet mit der Transaktion.
select pg_advisory_xact_lock(hashtextextended('nacho.files:' || @space::text, 0));

-- name: SumFileSizes :one
-- Was die Dateien des Space belegen. Eine angemeldete, aber nicht hochgeladene Datei zählt eine Stunde lang:
-- So lange kann ihr Upload noch laufen.
select coalesce(sum(size), 0)::bigint as total
from files
where space_id = @space_id
  and deleted_at is null
  and (status <> 'uploading' or created_at > @uploading_since);

-- name: NthNewestUploadSince :one
-- Wann das Mitglied seine n-neueste Datei seit since angemeldet hat (skip = n - 1), auch zurückgenommene und
-- blockierte: Sonst ginge die Grenze je Stunde mit jedem Zurücknehmen wieder auf. Hat es seither weniger
-- angemeldet, gibt es keine Zeile. Der Index files_uploader_idx liefert die Dateien schon in dieser Folge.
select created_at
from files
where space_id = @space_id
  and uploader_id = @uploader_id
  and created_at > @since
order by created_at desc
offset @skip limit 1;

-- name: CreateFile :one
insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key)
values (@space_id, @id, @conversation_id, @uploader_id, @name, @size, @object_key)
returning *;

-- name: GetFile :one
select *
from files
where space_id = @space_id
  and id = @id
  and deleted_at is null;

-- name: MarkFileUploaded :one
-- Der Upload ist bestätigt: Die Datei wartet auf ihre Prüfung. Eine Anmeldung, die nicht mehr zum Kontingent
-- zählt (SumFileSizes), ist verfallen und lässt sich nicht mehr bestätigen.
update files
set status     = 'scanning',
    media_type = @media_type
where space_id = @space_id
  and id = @id
  and status = 'uploading'
  and created_at > @uploading_since
  and deleted_at is null
returning *;

-- name: ReleaseFile :one
update files
set status    = 'released',
    unscanned = @unscanned
where space_id = @space_id
  and id = @id
  and status = 'scanning'
  and deleted_at is null
returning *;

-- name: BlockFile :one
-- Der Virenscan hat Schadsoftware gefunden: Die Datei ist für niemanden mehr abrufbar. Ihr Objekt geht wie jedes
-- andere erst 30 Tage, nachdem die Datei gelöscht ist.
update files
set status = 'blocked'
where space_id = @space_id
  and id = @id
  and status = 'scanning'
  and deleted_at is null
returning *;

-- name: SetFileImage :one
-- Was der Vorschaubild-Job am Bild gelesen und daraus gemacht hat; einmal je Datei. Auch an einer Datei, die
-- während des Jobs gelöscht wurde: Ihr Vorschaubild liegt dann schon im Objektspeicher, und das Aufräumen
-- findet es nur über diese Zeile.
update files
set width            = @width,
    height           = @height,
    thumbnail_key    = @thumbnail_key,
    thumbnail_width  = @thumbnail_width,
    thumbnail_height = @thumbnail_height
where space_id = @space_id
  and id = @id
  and thumbnail_key is null
returning *;

-- name: AttachFiles :many
-- Hängt Dateien an eine Nachricht, in der Reihenfolge von file_ids. Es zählt nur, was das Mitglied selbst für
-- diese Konversation hochgeladen und bestätigt hat, was noch an keiner Nachricht hängt und worin der Virenscan
-- nichts gefunden hat, auch wenn ein Tab das Event dazu verpasst hat.
update files
set message_id = @message_id,
    position   = array_position(@file_ids::uuid[], id)
where space_id = @space_id
  and id = any (@file_ids::uuid[])
  and conversation_id = @conversation_id
  and uploader_id = @uploader_id
  and message_id is null
  and status in ('scanning', 'released')
  and deleted_at is null
returning *;

-- name: ListAttachments :many
select *
from files
where space_id = @space_id
  and message_id = any (@message_ids::uuid[])
  and deleted_at is null
order by message_id, position;

-- name: CountAttachments :one
select count(*)
from files
where space_id = @space_id
  and message_id = @message_id
  and deleted_at is null;

-- name: MarkFileDeleted :execrows
-- Eine Datei zurücknehmen, die noch an keiner Nachricht hängt.
update files
set deleted_at = now()
where space_id = @space_id
  and id = @id
  and uploader_id = @uploader_id
  and message_id is null
  and deleted_at is null;

-- name: MarkFilesOfMessageDeleted :exec
update files
set deleted_at = now()
where space_id = @space_id
  and message_id = @message_id
  and deleted_at is null;

-- name: MarkFilesOfConversationDeleted :exec
-- Die Dateien eines gelöschten Channels, bevor er endgültig entfernt wird.
update files f
set deleted_at = now()
where f.space_id = @space_id
  and f.conversation_id = @conversation_id
  and f.deleted_at is null
  and exists (select
              from conversations c
              where c.space_id = f.space_id and c.id = f.conversation_id and c.deleted_at is not null);

-- name: AbandonFiles :one
select nacho_abandon_files(@created_before, @max_rows);

-- name: SpacesWithFilesToRemove :many
select nacho_spaces_with_files_to_remove(@deleted_before, @max_rows)::uuid as id;

-- name: ListFilesToRemove :many
select id, object_key, media_type, thumbnail_key
from files
where space_id = @space_id
  and deleted_at < @deleted_before
order by deleted_at
limit @max_rows;

-- name: RemoveFiles :execrows
delete from files
where space_id = @space_id
  and id = any (@ids::uuid[])
  and deleted_at is not null;

-- name: FilesWaitingForScan :many
select w.space_id::uuid as space_id, w.id::uuid as id, w.created_at::timestamptz as created_at
from nacho_files_waiting_for_scan(@created_before, @after_created, @after_id, @max_rows) w;
