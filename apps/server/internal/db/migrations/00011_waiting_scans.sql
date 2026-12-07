-- +goose Up

-- Files whose scan is pending. If the queue has given up the job of a file because clamd was missing for hours,
-- worker enqueues it again during the hourly cleanup (specification 5.10). There are usually few; the index
-- only holds them, in the order in which worker reads them page by page.
create index files_scanning_idx on files (created_at, id) where status = 'scanning' and deleted_at is null;

-- Across all Spaces: the files whose scan has been pending since before created_before, after
-- (after_created, after_id).
-- +goose StatementBegin
create function nacho_files_waiting_for_scan(created_before timestamptz, after_created timestamptz, after_id uuid, max_rows integer)
    returns table (space_id uuid, id uuid, created_at timestamptz)
    language sql stable security definer
    set search_path = public, pg_temp
    as $$
        select f.space_id, f.id, f.created_at
        from files f
        where f.status = 'scanning' and f.deleted_at is null and f.created_at < created_before
          and (f.created_at, f.id) > (after_created, after_id)
        order by f.created_at, f.id
        limit max_rows
    $$;
-- +goose StatementEnd

revoke all on function nacho_files_waiting_for_scan(timestamptz, timestamptz, uuid, integer) from public;
grant execute on function nacho_files_waiting_for_scan(timestamptz, timestamptz, uuid, integer) to nacho_app;

-- +goose Down
drop function nacho_files_waiting_for_scan(timestamptz, timestamptz, uuid, integer);
drop index files_scanning_idx;
