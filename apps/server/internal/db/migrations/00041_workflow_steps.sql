-- +goose Up

-- The steps that wait and that go on only if (specification 3.25). waiting_until is when a run that waits at a step
-- `delay` goes on: set while it waits there, null otherwise; job_id names the job queued for that moment.
-- stopped_step is the step `condition` that did not hold, for a run that ended as stopped.
alter table workflow_runs add column waiting_until timestamptz;
alter table workflow_runs add column stopped_step uuid;

-- +goose Down
alter table workflow_runs drop column stopped_step;
alter table workflow_runs drop column waiting_until;
