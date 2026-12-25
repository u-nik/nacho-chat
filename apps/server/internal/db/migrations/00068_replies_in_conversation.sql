-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00018: a scheduled message that is sent holds scheduled_messages while it
-- waits for messages, and in one transaction the migration would take the two the other way round. Every statement can
-- therefore run again: a pod that dies halfway leaves no version behind, and the next one starts from the top.

-- +goose Up

-- A reply that was also sent to its conversation (specification 3.8): one message with two places. seq stays the one in
-- its thread, conversation_seq is the one in the history, from the sequence of the conversation. Null for every other
-- message, and for every reply a pod of the previous release stores. The index on it is 00069.
alter table messages add column if not exists conversation_seq bigint;
-- +goose StatementBegin
alter table messages drop constraint if exists messages_conversation_seq_check;
alter table messages add constraint messages_conversation_seq_check
    check (conversation_seq is null or thread_root_id is not null) not valid;
-- +goose StatementEnd

-- Whether a scheduled reply goes to the conversation as well.
alter table scheduled_messages add column if not exists also_in_conversation boolean not null default false;

-- +goose Down
alter table scheduled_messages drop column if exists also_in_conversation;
alter table messages drop column if exists conversation_seq;
