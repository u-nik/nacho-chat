-- The built-in sign-in (specification 5.3): passwords, the lockout, the second factor, the links in emails and the
-- brakes in front of them. Accounts are not tenant data; these queries run outside a Space.

-- name: GetSignInAccount :one
-- The account an address names and whether it has one-time codes; no row without an account, or for one whose
-- deletion has begun.
select a.id,
       exists (select 1 from account_totp t where t.account_id = a.id)::boolean as has_totp
from accounts a
where lower(a.email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and a.deleted_at is null;

-- name: GetAccountIDByEmail :one
-- The account that carries an address, unless its deletion has begun.
select id
from accounts
where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and deleted_at is null;

-- name: ClaimSignInAttempt :one
-- An attempt with the password or the code counts before it is checked, as a failure until NoteSignedIn or
-- ReleaseSignInAttempt says otherwise: so a burst of attempts at once cannot outrun the lockout. From the tenth in a row
-- on, the account is locked for a minute, and for a minute more with every further one, 15 at most; failures more than
-- twelve hours after the last one start the count over (specification 5.3). No row while it is locked, or for an account
-- without a password; the hash and when it changed are those the attempt is checked against, failed_attempts the count
-- with this attempt.
update account_credentials
set failed_attempts = case when last_failed_at > now() - interval '12 hours' then failed_attempts else 0 end + 1,
    locked_until    = case
                          when case when last_failed_at > now() - interval '12 hours' then failed_attempts else 0 end + 1 >= 10
                              then now() + least(case when last_failed_at > now() - interval '12 hours' then failed_attempts else 0 end + 1 - 9, 15) * interval '1 minute'
                          else locked_until
                      end,
    last_failed_at  = now()
where account_id = @account_id
  and (locked_until is null or locked_until <= now())
returning password_hash, changed_at, failed_attempts;

-- name: ReleaseSignInAttempt :exec
-- The right password of an account with one-time codes: the attempt that ClaimSignInAttempt counted (failed_attempts
-- after it) is no failure, and a lockout it set goes with it, so that the step for the code, which counts on its own,
-- is not refused by its own password (specification 5.3). The failures before it stay: the password alone resets
-- nothing for whoever guesses codes. An attempt counted since keeps its lockout.
update account_credentials
set failed_attempts = greatest(failed_attempts - 1, 0),
    locked_until    = case when failed_attempts = @counted then null else locked_until end
where account_id = @account_id
  and failed_attempts > 0;

-- name: ShareAccountForSignIn :exec
-- The account of a sign-in that ends, locked before its password and its one-time codes, in the order every change of
-- the sign-in locks them (AGENTS.md): a reset or a change in the settings waits for the sign-in, or it for them.
select id
from accounts
where id = @account_id
for share;

-- name: LockCredentials :one
-- The password of an account, locked while a sign-in ends: a reset that came in between has changed it, and the
-- sign-in gives up instead of opening a session the reset would not end.
select password_hash, changed_at
from account_credentials
where account_id = @account_id
for update;

-- name: NoteSignedIn :exec
-- A sign-in went through: the count starts over.
update account_credentials
set failed_attempts = 0,
    locked_until    = null
where account_id = @account_id
  and (failed_attempts <> 0 or locked_until is not null);

-- name: RehashPassword :exec
-- The same password with the current parameters; nothing about the account changes. Only over the hash it was checked
-- against: never over a new password.
update account_credentials
set password_hash = @password_hash
where account_id = @account_id
  and password_hash = @checked_hash;

-- name: SetPassword :exec
-- A password set or reset: the count of failures and a lockout end with it.
insert into account_credentials (account_id, password_hash)
values (@account_id, @password_hash)
on conflict (account_id) do update
    set password_hash   = excluded.password_hash,
        failed_attempts = 0,
        locked_until    = null,
        changed_at      = now();

-- name: CreateBuiltInAccount :one
-- An account whose address a link confirmed just now. No row if another account carries the address meanwhile.
insert into accounts (id, email, email_confirmed_at)
values (@id, @email, now())
on conflict (lower(email)) where deleted_at is null and email <> '' do nothing
returning id;

-- name: LockSecondFactor :one
-- The one-time codes of an account, locked until the step is noted.
select secret, last_step
from account_totp
where account_id = @account_id
for update;

-- name: NoteOneTimeCodeStep :exec
-- The step a code was taken at, and the secret sealed anew with the newest key: a rotation of the keys then leaves no
-- secret behind that somebody signs in with (specification 5.3).
update account_totp
set last_step = @last_step,
    secret    = @secret
where account_id = @account_id;

-- name: UseRecoveryCode :execrows
update account_recovery_codes
set used_at = now()
where account_id = @account_id
  and code_hash = @code_hash
  and used_at is null;

-- name: RequestAccountLink :exec
-- A link for an account; it replaces the one of the same purpose. worker makes and sends it (specification 5.3).
insert into email_links (id, purpose, account_id, email, locale, expires_at)
values (@id, @purpose, @account_id, @email, @locale, @expires_at)
on conflict (account_id, purpose) where account_id is not null do update
    set id         = excluded.id,
        token_hash = null,
        email      = excluded.email,
        locale     = excluded.locale,
        expires_at = excluded.expires_at,
        created_at = now();

-- name: RequestRegistrationLink :exec
-- A link to register an address; it replaces the one before for the same address.
insert into email_links (id, purpose, account_id, email, locale, expires_at)
values (@id, 'register', null, @email, @locale, @expires_at)
on conflict (lower(email)) where purpose = 'register' do update
    set id         = excluded.id,
        token_hash = null,
        email      = excluded.email,
        locale     = excluded.locale,
        expires_at = excluded.expires_at,
        created_at = now();

-- name: GetEmailLinkToSend :one
-- The link a job sends, locked while worker gives it its secret. A retry after a failed delivery gives it a new one.
select l.id, l.purpose, l.account_id, l.email, l.locale, l.expires_at, coalesce(a.locale, '')::text as account_locale
from email_links l
left join accounts a on a.id = l.account_id
where l.id = @id
  and l.expires_at > now()
for update of l;

-- name: SetEmailLinkToken :exec
update email_links
set token_hash = @token_hash
where id = @id;

-- name: PeekEmailLink :one
-- The link a secret names, without using it up: the form is checked against its address first.
select id, purpose, account_id, email, expires_at
from email_links
where token_hash = @token_hash
  and expires_at > now();

-- name: TakeEmailLink :one
-- A link holds once: whoever takes it uses it up.
delete from email_links
where token_hash = @token_hash
  and expires_at > now()
returning id, purpose, account_id, email;

-- name: CountEmailSend :one
-- One email of the sign-in to an address, of five an hour; allowed is false from the sixth on. The address is kept as
-- a hash (specification 5.3).
insert into email_sends (address_hash, window_started_at, sent)
values (@address_hash, now(), 1)
on conflict (address_hash) do update
    set window_started_at = case
                                when email_sends.window_started_at <= now() - interval '1 hour' then now()
                                else email_sends.window_started_at
                            end,
        sent              = case
                                when email_sends.window_started_at <= now() - interval '1 hour' then 1
                                else email_sends.sent + 1
                            end
returning (sent <= 5)::boolean as allowed;

-- name: RememberCaptchaSolution :execrows
-- A solved challenge counts once per installation: no row if it was taken already.
insert into captcha_solutions (signature, expires_at)
values (@signature, @expires_at)
on conflict do nothing;

-- name: DeleteExpiredSignInBrakes :exec
-- What the captcha and the limit on emails no longer need.
with solutions as (delete from captcha_solutions where expires_at <= now())
delete from email_sends
where window_started_at <= now() - interval '1 hour';

-- name: GetMailAccount :one
-- Where a notice about the sign-in goes: the account's address and language, unless its deletion has begun.
select email, locale
from accounts
where id = @id
  and deleted_at is null;

-- name: GetMailAccountByEmail :one
-- The account a request for a link names, with where and in which language it reads email.
select id, email, locale
from accounts
where lower(email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
  and deleted_at is null;
