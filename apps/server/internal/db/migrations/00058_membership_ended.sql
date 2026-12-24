-- +goose NO TRANSACTION
-- Each statement commits on its own, as in 00018. The migration changes memberships and then invitations, and a request
-- of the previous release can hold invitations while it waits for memberships (the invitations offered to an account):
-- in one transaction the migration would wait for that request while holding what it waits for, and PostgreSQL would
-- abort one of the two. Every statement can therefore run again: a pod that dies halfway leaves no version behind, and
-- the next one starts from the top. Nobody reads the columns before the last statement is through.

-- +goose Up

-- When a membership ended, by removing the member or by them leaving (specification 3.3): an invitation from before
-- that brings nobody back (3.4). Null for a membership that has not ended, for the stand-in of somebody of another
-- Space, who has none here (3.27), and for one that a pod of the previous release ends. updated_at then stands for the
-- end, as it does for the rows that are there already: it is the end or later.
alter table memberships add column if not exists ended_at timestamptz;
update memberships set ended_at = updated_at where status = 'removed' and kind <> 'external' and ended_at is null;

-- When an invitation by email was last renewed: from then on it counts as made at that moment. Null for one that was
-- never renewed. An open one renewed before this migration shows it by its end, which is 7 days after it was sent; the
-- minute covers what the clocks of application and database differ by.
alter table invitations add column if not exists renewed_at timestamptz;
update invitations
set renewed_at = expires_at - interval '7 days'
where kind = 'email'
  and revoked_at is null
  and uses = 0
  and renewed_at is null
  and expires_at > created_at + interval '7 days 1 minute';

-- +goose Down
alter table invitations drop column if exists renewed_at;
alter table memberships drop column if exists ended_at;
