-- The built-in sign-in (specification 5.3): passwords, the lockout, the second factor, the links in emails and the
-- brakes in front of them. Accounts are not tenant data; these queries run outside a Space.

-- name: GetSignInAccount :one
-- The account an address names and which second factors it has; no row without an account, or for one whose deletion
-- has begun.
select a.id,
       exists (select 1 from account_totp t where t.account_id = a.id)::boolean     as has_totp,
       exists (select 1 from account_passkeys p where p.account_id = a.id)::boolean as has_passkeys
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
-- The right password of an account with a second factor: the attempt that ClaimSignInAttempt counted (failed_attempts
-- after it) is no failure, and a lockout it set goes with it, so that the second step, which counts on its own, is not
-- refused by its own password (specification 5.3). The failures before it stay: the password alone resets nothing for
-- whoever guesses codes. An attempt counted since keeps its lockout.
update account_credentials
set failed_attempts = greatest(failed_attempts - 1, 0),
    locked_until    = case when failed_attempts = @counted then null else locked_until end
where account_id = @account_id
  and failed_attempts > 0;

-- name: ClaimBrowserAttempt :one
-- An attempt from a browser the account is known in: it counts on the browser's own counter, by the rules of
-- ClaimSignInAttempt, and neither the account's count nor its lockout matters (specification 5.3). No row while the
-- browser is locked, or if the account is not known in it (BrowserIsKnown tells the two apart).
update account_browsers b
set failed_attempts = case when b.last_failed_at > now() - interval '12 hours' then b.failed_attempts else 0 end + 1,
    locked_until    = case
                          when case when b.last_failed_at > now() - interval '12 hours' then b.failed_attempts else 0 end + 1 >= 10
                              then now() + least(case when b.last_failed_at > now() - interval '12 hours' then b.failed_attempts else 0 end + 1 - 9, 15) * interval '1 minute'
                          else b.locked_until
                      end,
    last_failed_at  = now()
from account_credentials c
where b.id = @id
  and b.account_id = @account_id
  and b.expires_at > now()
  and (b.locked_until is null or b.locked_until <= now())
  and c.account_id = b.account_id
  and c.changed_at <= b.created_at
returning c.password_hash, c.changed_at, b.failed_attempts;

-- name: BrowserIsKnown :one
-- Whether an account is still known in a browser. A password changed since voids the browser even where a pod of the
-- previous release changed it, which does not remove the row.
select exists (select 1
               from account_browsers b
               join account_credentials c on c.account_id = b.account_id
               where b.id = @id
                 and b.account_id = @account_id
                 and b.expires_at > now()
                 and c.changed_at <= b.created_at)::boolean;

-- name: ReleaseBrowserAttempt :exec
-- ReleaseSignInAttempt for an attempt that ClaimBrowserAttempt counted.
update account_browsers
set failed_attempts = greatest(failed_attempts - 1, 0),
    locked_until    = case when failed_attempts = @counted then null else locked_until end
where id = @id
  and failed_attempts > 0;

-- name: NoteBrowserAttemptSucceeded :exec
-- The right password in the settings, from a browser the account is known in: the browser's count starts over. The
-- account's stays, since it counts what others try.
update account_browsers
set failed_attempts = 0,
    locked_until    = null
where id = @id
  and (failed_attempts <> 0 or locked_until is not null);

-- name: AddAccountBrowser :exec
-- Makes an account known in the browser that signs in with the password or sets it. After ShareAccountForSignIn or
-- LockAccountLinks in the same transaction, so that a reset or the end of every session that comes later finds the row.
insert into account_browsers (id, account_id, expires_at)
values (@id, @account_id, @expires_at);

-- name: DeleteAccountBrowser :exec
delete from account_browsers
where id = @id
  and account_id = @account_id;

-- name: DeleteAccountBrowsers :exec
-- After a new password and with the end of every session, the account is known in no browser any more.
delete from account_browsers
where id in (select l.id from account_browsers l where l.account_id = @account_id order by l.id for update);

-- name: DeleteExpiredAccountBrowsers :exec
-- One that somebody holds goes the next time.
delete from account_browsers
where id in (select l.id from account_browsers l where l.expires_at <= now() for update skip locked);

-- name: ListAccountBrowsers :many
-- For the access request: since when, and until when, an account is known in browsers.
select created_at, expires_at
from account_browsers
where account_id = @account_id
  and expires_at > now()
order by created_at, id;

-- name: ShareAccountForSignIn :exec
-- The account of a sign-in that ends, locked before its password and its second factors, in the order every change of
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
select l.id, l.purpose, l.account_id, l.email, l.locale, l.expires_at, coalesce(a.locale, '')::text as account_locale,
       coalesce(l.provider, '')::text as provider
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

-- name: GetIdentityLink :one
-- The link of a sign-in through a provider that a secret names, without using it up. The browser that began the
-- sign-in and what the provider calls the identity count only where they were written for this link (details_of): a
-- pod of the release before that replaces a link leaves those of the one before. Without them, no browser and the
-- provider's subject.
select id,
       account_id,
       email,
       coalesce(provider, '')::text                                                 as provider,
       coalesce(subject, '')::text                                                  as subject,
       coalesce(name, '')::text                                                     as name,
       coalesce(case when details_of = id then browser_hash end, ''::bytea)::bytea  as browser_hash,
       coalesce(case when details_of = id then identity end, subject, '')::text     as identity
from email_links
where token_hash = @token_hash
  and purpose = 'link_identity'
  and expires_at > now();

-- name: TakeEmailLink :one
-- A link holds once: whoever takes it uses it up.
delete from email_links
where token_hash = @token_hash
  and expires_at > now()
returning id, purpose, account_id, email, provider, subject, name;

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

-- name: AccountHasSecondFactor :one
-- Whether the password alone does not sign the account in: it has one-time codes or a passkey.
select (exists (select 1 from account_totp t where t.account_id = @account_id)
     or exists (select 1 from account_passkeys p where p.account_id = @account_id))::boolean;

-- name: GetSecondFactors :one
-- Which second factors an account has, for a sign-in that holds the account (ShareAccountForSignIn): one added since its
-- password was looked up counts as well.
select exists (select 1 from account_totp t where t.account_id = @account_id)::boolean     as has_totp,
       exists (select 1 from account_passkeys p where p.account_id = @account_id)::boolean as has_passkeys;

-- name: ListPasskeys :many
-- The passkeys of an account, the oldest first, as the settings show them.
select id, name, created_at
from account_passkeys
where account_id = @account_id
order by created_at, id;

-- name: LockPasskeys :many
-- What an answer of a passkey is checked against, locked until the counter it reports is stored.
select id, credential_id, public_key, sign_count, backup_eligible
from account_passkeys
where account_id = @account_id
order by id
for update;

-- name: ListPasskeyCredentials :many
-- What the browser needs to ask the authenticators for a passkey of the account.
select credential_id, transports
from account_passkeys
where account_id = @account_id
order by created_at, id;

-- name: AddPasskey :one
-- No row if the authenticator's credential is there already, of this account or another.
insert into account_passkeys (id, account_id, credential_id, public_key, sign_count, backup_eligible, transports, name)
values (@id, @account_id, @credential_id, @public_key, @sign_count, @backup_eligible, @transports, @name)
on conflict (credential_id) do nothing
returning id, name, created_at;

-- name: NotePasskeyCounter :exec
update account_passkeys
set sign_count = @sign_count
where id = @id;

-- name: DeletePasskey :execrows
delete from account_passkeys
where account_id = @account_id
  and id = @id;

-- name: DeletePasskeys :execrows
delete from account_passkeys
where id in (select p.id from account_passkeys p where p.account_id = @account_id order by p.id for update);

-- name: UsePasskeyChallenge :execrows
-- A challenge counts once per installation: no row if an answer to it came before.
insert into used_passkey_challenges (challenge_hash, expires_at)
values (@challenge_hash, @expires_at)
on conflict do nothing;

-- name: RememberCaptchaSolution :execrows
-- A solved challenge counts once per installation: no row if it was taken already.
insert into captcha_solutions (signature, expires_at)
values (@signature, @expires_at)
on conflict do nothing;

-- name: DeleteExpiredSignInBrakes :exec
-- What the captcha, the passkeys and the limit on emails no longer need. What somebody holds goes the next time.
with solutions as (
    delete from captcha_solutions
    where signature in (select l.signature from captcha_solutions l where l.expires_at <= now() for update skip locked)),
challenges as (
    delete from used_passkey_challenges
    where challenge_hash in (select l.challenge_hash
                             from used_passkey_challenges l
                             where l.expires_at <= now()
                             for update skip locked))
delete from email_sends
where address_hash in (select l.address_hash
                       from email_sends l
                       where l.window_started_at <= now() - interval '1 hour'
                       for update skip locked);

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

-- name: GetAccountSecurity :one
-- What the settings show of the sign-in of an account: no secret, only whether and since when.
select a.email_confirmed_at,
       c.changed_at                                                                       as password_changed_at,
       t.created_at                                                                       as one_time_codes_since,
       (select count(*) from account_recovery_codes r where r.account_id = a.id and r.used_at is null)::integer as recovery_codes_left
from accounts a
left join account_credentials c on c.account_id = a.id
left join account_totp t on t.account_id = a.id
where a.id = @id
  and a.deleted_at is null;

-- name: ListAccountIdentities :many
select provider, subject, created_at
from account_identities
where account_id = @account_id
order by provider;

-- name: GetSessionStart :one
-- When the sign-in of a session began; its copy for the desktop app keeps the start of the session it copies.
select created_at
from sessions
where id = @id
  and expires_at > now();

-- name: GetAccountEmail :one
select email
from accounts
where id = @id
  and deleted_at is null;

-- name: GetPasswordOwner :one
-- What a new password of the account must not be: its address, or its name with digits.
select email, name
from accounts
where id = @id
  and deleted_at is null;

-- name: ChangeAccountEmail :one
-- The address a link confirmed becomes the account's, unless another account carries it meanwhile; the old one comes
-- back for the notice.
update accounts a
set email              = @email,
    email_confirmed_at = now(),
    version            = a.version + 1,
    updated_at         = now()
from (select email as previous from accounts where id = @id) old
where a.id = @id
  and a.deleted_at is null
  and not exists (select 1
                  from accounts other
                  where lower(other.email) = lower(sqlc.arg(email)::text collate "pg_c_utf8")
                    and other.deleted_at is null
                    and other.id <> a.id)
returning old.previous;

-- name: LockAccountLinks :exec
-- Before what takes, removes or replaces the links of an account in its transaction: they wait for each other here
-- instead of each holding a link the other removes (a reset and the confirmation of a new address at once).
select id
from accounts
where id = @account_id
for no key update;

-- name: DeleteAccountLinks :exec
-- The links an account still has, sent to an address that may no longer be its own. They are named by their purpose, of
-- which an account has one link each: a link that is replaced at this moment gets another ID, and must go all the same.
delete from email_links d
where d.account_id = @account_id
  and d.purpose in (select l.purpose from email_links l where l.account_id = @account_id order by l.id for update);

-- name: QueueEmailNotice :exec
insert into email_notices (id, account_id, email, kind)
values (@id, @account_id, @email, @kind);

-- name: GetEmailNotice :one
select account_id, email, kind
from email_notices
where id = @id;

-- name: DeleteStaleEmailNotices :exec
-- Notices whose job is gone without removing them, at the latest once River has stopped trying (specification 5.3).
delete from email_notices
where created_at < now() - interval '30 days';

-- name: DeleteEmailNotice :exec
delete from email_notices
where id = @id;

-- name: EnableOneTimeCodes :exec
-- One-time codes set up anew replace the ones before, and the step a code was taken at goes with them.
insert into account_totp (account_id, secret, last_step)
values (@account_id, @secret, @last_step)
on conflict (account_id) do update
    set secret     = excluded.secret,
        last_step  = excluded.last_step,
        created_at = now();

-- name: DeleteOneTimeCodes :execrows
delete from account_totp
where account_id = @account_id;

-- name: DeleteRecoveryCodes :exec
delete from account_recovery_codes d
where d.account_id = @account_id
  and d.code_hash in (select l.code_hash
                      from account_recovery_codes l
                      where l.account_id = @account_id
                      order by l.code_hash
                      for update);

-- name: AddRecoveryCode :exec
insert into account_recovery_codes (account_id, code_hash)
values (@account_id, @code_hash);

-- name: RequestIdentityLink :exec
-- A link that links an identity of a provider to the account of its address; it replaces the account's link of the
-- same purpose (specification 5.3). browser_hash is that of the cookie of the browser that began the sign-in, identity
-- what the provider calls it.
insert into email_links (id, purpose, account_id, email, locale, expires_at, provider, subject, browser_hash, identity,
                         details_of)
values (@id, 'link_identity', @account_id, @email, @locale, @expires_at, @provider, @subject, @browser_hash, @identity,
        @id)
on conflict (account_id, purpose) where account_id is not null do update
    set id           = excluded.id,
        token_hash   = null,
        email        = excluded.email,
        locale       = excluded.locale,
        expires_at   = excluded.expires_at,
        provider     = excluded.provider,
        subject      = excluded.subject,
        browser_hash = excluded.browser_hash,
        identity     = excluded.identity,
        details_of   = excluded.details_of,
        created_at   = now();

-- name: RequestNewIdentityLink :exec
-- A link that confirms the address an identity of a provider reported, where no account carries it: opening it creates
-- the account, linked to the identity, with the name the provider gave. It replaces the one before for the address.
insert into email_links (id, purpose, account_id, email, locale, expires_at, provider, subject, name, browser_hash,
                         identity, details_of)
values (@id, 'link_identity', null, @email, @locale, @expires_at, @provider, @subject, @name, @browser_hash, @identity,
        @id)
on conflict (lower(email)) where purpose = 'link_identity' and account_id is null do update
    set id           = excluded.id,
        token_hash   = null,
        email        = excluded.email,
        locale       = excluded.locale,
        expires_at   = excluded.expires_at,
        provider     = excluded.provider,
        subject      = excluded.subject,
        name         = excluded.name,
        browser_hash = excluded.browser_hash,
        identity     = excluded.identity,
        details_of   = excluded.details_of,
        created_at   = now();

-- name: GetIdentityAccount :one
-- The account an identity of a provider signs in, and whether its deletion has begun.
select a.id, (a.deleted_at is not null)::boolean as deleting
from account_identities i
join accounts a on a.id = i.account_id
where i.provider = @provider
  and i.subject = @subject;

-- name: DetachSessionFromProvider :exec
-- The session that unlinked the provider it was signed in through stays, as a session of Nacho's own: it keeps no
-- refresh token and no name of the provider's sign-in, so that nothing of the provider reaches it any more.
update sessions
set refresh_token       = ''::bytea,
    token_expires_at    = expires_at,
    keycloak_session_id = 'nacho:' || gen_random_uuid()
where id = @id
  and identity_provider = @provider
  and octet_length(refresh_token) > 0;

-- name: LinkIdentity :execrows
-- Links an identity of a provider to an account; nothing if the identity signs another account in already, or the
-- account has another identity of the provider.
insert into account_identities (account_id, provider, subject)
values (@account_id, @provider, @subject)
on conflict do nothing;

-- name: DeleteIdentityLink :exec
-- The link that would link an identity to an account that has it by now, under the lock of the account's links.
delete from email_links
where account_id = @account_id::uuid
  and purpose = 'link_identity'
  and provider = @provider::text
  and subject = @subject::text;

-- name: UnlinkIdentity :execrows
delete from account_identities
where account_id = @account_id
  and provider = @provider;

-- name: GetWaysIn :one
-- How an account signs in: with a password, and with how many identities of providers.
select exists (select 1 from account_credentials c where c.account_id = @account_id) as has_password,
       (select count(*) from account_identities i where i.account_id = @account_id)::int as identities;

-- name: CreateProviderAccount :one
-- An account for an identity of a provider whose address counts as confirmed, with the name the provider gave. No row
-- if another account carries the address meanwhile.
insert into accounts (id, email, name, email_confirmed_at)
values (@id, @email, @name, now())
on conflict (lower(email)) where deleted_at is null and email <> '' do nothing
returning id;


