-- name: UpsertAccount :one
insert into accounts (id, keycloak_id, email)
values (@id, @keycloak_id, @email)
on conflict (keycloak_id) do update
    set email      = excluded.email,
        updated_at = case when accounts.email is distinct from excluded.email then now() else accounts.updated_at end
returning id, email, created_at;

-- name: GetAccount :one
select id, email, created_at
from accounts
where id = @id;

-- name: UpdateAccountEmail :exec
update accounts
set email      = @email,
    updated_at = now()
where id = @id
  and email is distinct from @email;
