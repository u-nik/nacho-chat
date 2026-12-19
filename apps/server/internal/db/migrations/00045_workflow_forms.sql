-- +goose Up

-- Forms (specification 3.7, 3.25): the buttons of a message get a second kind, a form. form is the form behind the
-- one button, as the API carries it (title, introduction, fields); null for buttons that decide by themselves.
-- answers are the answers of the form that was sent, by the key of their field, from the moment it is sent until the
-- run that waits for them has taken them into its variables, which clears them; null otherwise. Neither is in the
-- export of a Space, which says only that the buttons open a form.
alter table message_actions add column form jsonb;
alter table message_actions add column answers jsonb;

-- Who filled in the form of a step of the type form, for the history; null for every other step. No row has one yet:
-- `not valid` spares the scan of the table, and every row written from now on is checked.
alter table workflow_run_steps add column member_id uuid;
alter table workflow_run_steps
    add constraint workflow_run_steps_member_fk foreign key (space_id, member_id) references memberships (space_id, id)
        not valid;

-- +goose Down
alter table workflow_run_steps drop constraint workflow_run_steps_member_fk;
alter table workflow_run_steps drop column member_id;
alter table message_actions drop column answers;
alter table message_actions drop column form;
