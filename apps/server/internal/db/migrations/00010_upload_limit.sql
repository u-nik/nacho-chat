-- +goose Up

-- Every file registration counts how many files the member has registered in the last hour (specification
-- 5.7). Without this index the count would read all files of the Space.
create index files_uploader_idx on files (space_id, uploader_id, created_at);

-- +goose Down
drop index files_uploader_idx;
