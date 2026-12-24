-- +goose Up

-- Whether the content of a file that was announced and never confirmed lies in the object storage (specification 3.11,
-- 5.10): what a Space occupies counts it as long as it may. Null as long as nobody has looked, which counts as well, and
-- for every file that was confirmed; false once worker has found nothing there and made sure that nothing can arrive any
-- more. Pods of the previous release leave it alone.
alter table files add column arrived boolean;

-- What the thumbnail of a file takes up in the object storage, in bytes, noted before it is stored: what a Space occupies
-- counts it with its file. Null for a file without one, and for a thumbnail that a pod of the previous release or an
-- earlier one stored; those count nothing.
alter table files add column thumbnail_size bigint;

-- The announcements worker still has to look at. There are usually few; the index only holds them, in the order in which
-- worker reads them page by page.
create index files_uploading_idx on files (created_at, id) where status = 'uploading' and arrived is null;

-- Across all Spaces: the files announced before created_before whose content nobody has looked for, after
-- (after_created, after_id). The copy of a file of a shared channel (original_id) waits until it is deleted: until then,
-- a job may still copy its object (specification 5.14).
-- +goose StatementBegin
create function nacho_lapsed_uploads(created_before timestamptz, after_created timestamptz, after_id uuid, max_rows integer)
    returns table (space_id uuid, id uuid, created_at timestamptz, object_key text)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select f.space_id, f.id, f.created_at, f.object_key
        from files f
        where f.status = 'uploading' and f.arrived is null and f.created_at < created_before
          and (f.original_id is null or f.deleted_at < created_before)
          and (f.created_at, f.id) > (after_created, after_id)
        order by f.created_at, f.id
        limit max_rows
    $$;
-- +goose StatementEnd

revoke all on function nacho_lapsed_uploads(timestamptz, timestamptz, uuid, integer) from public;
grant execute on function nacho_lapsed_uploads(timestamptz, timestamptz, uuid, integer) to nacho_app;

-- +goose Down
drop function nacho_lapsed_uploads(timestamptz, timestamptz, uuid, integer);
drop index files_uploading_idx;
alter table files drop column thumbnail_size;
alter table files drop column arrived;
