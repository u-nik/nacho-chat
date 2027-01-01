-- +goose Up

-- Whether formulas in messages are drawn (specification 3.7): off until an owner allows it, for what draws them is large.
alter table spaces add column formulas boolean not null default false;

-- +goose Down
alter table spaces drop column formulas;
