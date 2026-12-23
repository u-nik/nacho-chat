-- +goose Up

-- The name of the connected application through which a person sent a message, or edited it last (specification 3.30).
-- Null for every other message, and for those a pod of the previous release stores. A message that waits for its time
-- keeps it until then.
alter table messages add column via text;
alter table scheduled_messages add column via text;

-- +goose Down
alter table scheduled_messages drop column via;
alter table messages drop column via;
