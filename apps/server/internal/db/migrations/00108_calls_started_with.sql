-- +goose Up

-- With what a call began: talking, or somebody's screen (specification 3.29, #371). It changes what the call is named,
-- whom it rings for and when the clients leave it, and never changes itself. A pod of the previous release writes none
-- and starts an ordinary call. The default is constant, so no row is rewritten.
alter table calls
    add column started_with text not null default 'voice' check (started_with in ('voice', 'screen'));

-- +goose Down
alter table calls drop column started_with;
