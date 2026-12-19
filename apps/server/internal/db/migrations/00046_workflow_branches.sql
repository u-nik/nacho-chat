-- +goose Up

-- The step that takes one of several ways (specification 3.25). For an executed step `branch`, branch is the way the
-- run took: the position of the branch among the branches of the step, from 0, or -1 for "otherwise"; branch_name is
-- the name that branch had then, null for "otherwise". Both are null for every other step. The run's copy of its
-- steps goes when it ends, so the history keeps the name itself.
alter table workflow_run_steps add column branch smallint;
alter table workflow_run_steps add column branch_name text;

-- +goose Down
alter table workflow_run_steps drop column branch_name;
alter table workflow_run_steps drop column branch;
