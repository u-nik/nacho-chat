-- +goose Up

-- Workflows that start at a time somebody chose (specification 3.25). A published workflow with the trigger
-- schedule has one job, workflow_schedule, enqueued at its next time; schedule_job_id names it, and a job that is not
-- the one named does nothing, as for scheduled messages (3.19). next_run_at is that time, for the representation of
-- the workflow; last_scheduled_at the time the schedule last came due, which the page of a workflow that ran once
-- shows. Neither counts as a change of the record: the version stays.
alter table workflows add column schedule_job_id bigint;
alter table workflows add column next_run_at timestamptz;
alter table workflows add column last_scheduled_at timestamptz;

-- +goose Down
alter table workflows drop column last_scheduled_at;
alter table workflows drop column next_run_at;
alter table workflows drop column schedule_job_id;
