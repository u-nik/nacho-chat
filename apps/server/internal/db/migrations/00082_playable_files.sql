-- +goose Up

-- What the client that uploaded an audio or video file said about it (specification 3.11): how long it plays and, for a
-- video, how large its picture is. Hints for the layout: the server checks their bounds and nothing else. Null where the
-- client said nothing, and for every file a pod of the previous release stores. The columns are not width and height,
-- which say that the server has read the file as an image: a pod of the previous release would show it as one.
alter table files add column duration_ms bigint;
alter table files add column video_width integer;
alter table files add column video_height integer;

-- +goose Down
alter table files drop column video_height;
alter table files drop column video_width;
alter table files drop column duration_ms;
