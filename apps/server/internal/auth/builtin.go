package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The built-in sign-in (docs/specification.md 5.3): registration through a link to the address, sign-in with the
// password and, where the account has a second factor, a one-time code or a passkey, and a new password through a link.
// Its answers do not say whether an address has an account; the emails it asks for say that to the mailbox alone. No
// address, password, code or link goes into a log line or a job: jobs carry IDs, and worker makes the links when it
// sends them (SignInMail).

const (
	// LinkLifetime is how long a link in an email holds.
	LinkLifetime = 30 * time.Minute
	// SecondStepLifetime is how long the step between password and second factor holds.
	SecondStepLifetime = 5 * time.Minute
	purposeSecondStep  = "sign-in-second-step"
	// productName is the application's name where the installation gave it none of its own.
	productName = "Nacho"
)

// The purposes of a link in an email (email_links.purpose).
const (
	LinkRegister      = "register"
	LinkSetPassword   = "set_password"
	LinkResetPassword = "reset_password"
)

// Errors of the built-in sign-in; the API turns each into its code.
var (
	// ErrInvalidCredentials means the address, the password, the code or the passkey did not sign anybody in: an unknown
	// address, a wrong password, a locked account, a wrong code and a refused passkey answer alike.
	ErrInvalidCredentials = errors.New("auth: address, password, code or passkey wrong")
	// ErrLinkInvalid means a link from an email is unknown, used, expired or meant for something else.
	ErrLinkInvalid = errors.New("auth: link unknown, used or expired")
	// ErrSecondStepExpired means the step between password and second factor is over: the sign-in starts again.
	ErrSecondStepExpired = errors.New("auth: second step of the sign-in expired")
	// ErrRegistrationClosed means nobody registers on this installation.
	ErrRegistrationClosed = errors.New("auth: registration is off")
)

// BuiltIn runs the built-in sign-in.
type BuiltIn struct {
	pool         *pgxpool.Pool
	queries      *dbgen.Queries
	sessions     *Manager
	passwords    *Passwords
	captcha      *Captcha
	box          *secret.Box
	jobs         Jobs
	registration installation.Registration
	// providers are the identity providers next to the password; passwordOff: only they sign in (WithProviders).
	providers   *Providers
	passwordOff bool
	// passkeys checks passkeys; nil where the installation's address does not work with them (WithPasskeys).
	passkeys *Passkeys
	// appName is the name of the application in this installation (WithAppName), which makes no password with digits.
	appName string
	// failures counts the sign-ins refused for a wrong address, password, code or passkey, without address or person
	// (docs/specification.md 4.4): the alert NachoSignInErrors watches it.
	failures prometheus.Counter
	now      func() time.Time
}

// NewBuiltIn returns the built-in sign-in. captcha is nil where the installation switched the captcha off.
func NewBuiltIn(pool *pgxpool.Pool, sessions *Manager, passwords *Passwords, captcha *Captcha, box *secret.Box, jobs Jobs, registration installation.Registration) *BuiltIn {
	return &BuiltIn{
		pool: pool, queries: dbgen.New(pool), sessions: sessions, passwords: passwords, captcha: captcha, box: box,
		jobs: jobs, registration: registration, now: time.Now,
		failures: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "nacho_sign_in_failures_total",
			Help: "Sign-ins refused for a wrong address, password, one-time code or passkey, or unchecked because of too many failures from their IP address.",
		}),
	}
}

// WithAppName sets the name of the application in this installation, which a new password must not be with digits, and
// returns b. The product's own name counts either way.
func (b *BuiltIn) WithAppName(name string) *BuiltIn {
	b.appName = name
	return b
}

// checkPassword holds a new password against the rules (CheckPassword) and returns the field error of field, or nil.
// Everything that sets a password calls it. name is the person's, empty where none is known yet.
func (b *BuiltIn) checkPassword(field, password, email, name string) error {
	fields := &validate.Fields{}
	if code := CheckPassword(password, email, productName, b.appName, name); code != "" {
		fields.Add(field, code)
	}
	return fields.Err()
}

// Describe and Collect make the count of refused sign-ins a metric of api.
func (b *BuiltIn) Describe(ch chan<- *prometheus.Desc) { b.failures.Describe(ch) }

func (b *BuiltIn) Collect(ch chan<- prometheus.Metric) { b.failures.Collect(ch) }

// CountBraked counts a sign-in or a second step that api refused before it came here, because its IP address failed too
// often: whoever guesses goes on counting for the alert.
func (b *BuiltIn) CountBraked() { b.failures.Inc() }

// countRefusal counts a sign-in or a second step that ended with *err as refused, if it did.
func (b *BuiltIn) countRefusal(err *error) {
	if errors.Is(*err, ErrInvalidCredentials) {
		b.failures.Inc()
	}
}

// Captcha is the captcha of the registration, nil where it is switched off.
func (b *BuiltIn) Captcha() *Captcha { return b.captcha }

// Registration says who may register.
func (b *BuiltIn) Registration() installation.Registration { return b.registration }

// addressHash is what the limit on emails keeps of an address: its SHA-256 in lower case.
func addressHash(email string) []byte {
	sum := sha256.Sum256([]byte("nacho email address\x00" + strings.ToLower(email)))
	return sum[:]
}

// checkAddress returns the address as the form typed it, trimmed, or the field error.
func checkAddress(email string) (string, error) {
	fields := &validate.Fields{}
	email = fields.Email("email", email)
	if err := fields.Err(); err != nil {
		return "", err
	}
	return email, nil
}

// ConfirmableAddress reports whether the built-in sign-in may confirm an address and make it an account's
// (docs/specification.md 5.3). Addresses are compared in lower case (accounts_email_key, the list of platform admins,
// invitations); an address whose lower case is another address's would take that one over. So the domain is ASCII,
// as an international one is written in punycode, and no character outside ASCII may change in lower case: "İ" turns
// into "i" there, while the mail goes to a different domain, and the Kelvin sign into "k".
func ConfirmableAddress(email string) bool {
	at := strings.LastIndexByte(email, '@')
	if at < 1 {
		return false
	}
	for _, r := range email[at+1:] {
		if r > unicode.MaxASCII {
			return false
		}
	}
	for _, r := range email[:at] {
		if r > unicode.MaxASCII && unicode.ToLower(r) != r {
			return false
		}
	}
	return true
}

// Register asks for a link to register the address (docs/specification.md 5.3). The answer is the same whether the
// address has an account or not: an address without one gets the link, one with an account a notice that says so.
// language is that of the page, for the email to an address without an account.
func (b *BuiltIn) Register(ctx context.Context, email, captchaPayload, language string) error {
	if !b.registration.Offered() {
		return ErrRegistrationClosed
	}
	email, err := checkAddress(email)
	if err != nil {
		return err
	}
	if !ConfirmableAddress(email) {
		fields := &validate.Fields{}
		fields.Add("email", apierror.FieldInvalid)
		return fields.Err()
	}
	if !b.registration.Allows(email) {
		fields := &validate.Fields{}
		fields.Add("email", apierror.FieldNotAllowed)
		return fields.Err()
	}
	var solution []byte
	var solutionExpires time.Time
	if b.captcha != nil {
		solution, solutionExpires, err = b.captcha.Verify(captchaPayload)
		if err != nil {
			return ErrCaptcha
		}
	}
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if solution != nil {
			taken, err := queries.RememberCaptchaSolution(ctx, dbgen.RememberCaptchaSolutionParams{Signature: solution, ExpiresAt: solutionExpires})
			if err != nil {
				return fmt.Errorf("remember captcha solution: %w", err)
			}
			if taken == 0 {
				return ErrCaptcha
			}
		}
		allowed, err := queries.CountEmailSend(ctx, addressHash(email))
		if err != nil {
			return fmt.Errorf("count email: %w", err)
		}
		accountID, err := queries.GetAccountIDByEmail(ctx, email)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			if !allowed {
				return nil
			}
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			err = queries.RequestRegistrationLink(ctx, dbgen.RequestRegistrationLinkParams{
				ID: id, Email: email, Locale: mailLanguage(language), ExpiresAt: b.now().Add(LinkLifetime),
			})
			if err != nil {
				return fmt.Errorf("request registration link: %w", err)
			}
			return b.queue(ctx, tx, SignInLinkArgs{LinkID: id})
		case err != nil:
			return fmt.Errorf("look up account: %w", err)
		}
		if !allowed {
			return nil
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeAlreadyRegistered, Language: mailLanguage(language)})
	})
}

// mailLanguage returns the language of the page as one an email is written in.
func mailLanguage(language string) string {
	if language == locale.German {
		return locale.German
	}
	return locale.English
}

func (b *BuiltIn) queue(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
	if _, err := b.jobs.InsertTx(ctx, tx, args, nil); err != nil {
		return fmt.Errorf("queue %s: %w", args.Kind(), err)
	}
	return nil
}

// SignInResult is how a sign-in with a password ended: with a session, or with the step for the second factor.
type SignInResult struct {
	// SessionToken is the value of the session cookie when the sign-in is done.
	SessionToken string
	// SecondStep is the sealed value of the cookie that carries the sign-in to the second factor.
	SecondStep string
	// OneTimeCodes and Passkeys say which second factors the account has.
	OneTimeCodes, Passkeys bool
	// Browser is the value of BrowserCookie when the sign-in is done: the account is known in this browser now.
	Browser string
}

// secondStep is what lies between password and second factor, sealed in a cookie: whose sign-in it is, until when, and
// when the password last changed, so that a reset in between ends it. It carries no secret of the account.
type secondStep struct {
	AccountID uuid.UUID `json:"a"`
	Expires   int64     `json:"e"`
	Changed   int64     `json:"c"`
}

// SignIn checks address and password (docs/specification.md 5.3). An unknown address, an account without a password, a
// locked account and a wrong password answer alike with ErrInvalidCredentials, after a hash computed all the same.
// The attempt counts before the hash is checked (claimAttempt), so that attempts at once cannot outrun the lockout, on
// the counter of the browser where the account is known in it; a sign-in that goes through ends the count. One that
// leads to the second factor takes back only its own attempt, with a lockout that attempt set: the password alone does
// not reset the count for whoever guesses codes, and does not lock out its own second step.
func (b *BuiltIn) SignIn(ctx context.Context, email, password string) (_ SignInResult, err error) {
	defer b.countRefusal(&err)
	email = strings.TrimSpace(email)
	if len(email) > 255 || len(password) > MaxPasswordBytes {
		return SignInResult{}, b.refuse(ctx, password)
	}
	account, err := b.queries.GetSignInAccount(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) {
		// The round trip an attempt of an account costs; it changes no row.
		if _, err := b.claimAttempt(ctx, b.queries, uuid.Nil); err != nil && !errors.Is(err, errNoAttempt) {
			return SignInResult{}, err
		}
		return SignInResult{}, b.refuse(ctx, password)
	}
	if err != nil {
		return SignInResult{}, fmt.Errorf("look up account: %w", err)
	}
	claimed, err := b.claimAttempt(ctx, b.queries, account.ID)
	if errors.Is(err, errNoAttempt) {
		// Locked, or no password: no password is checked, but the time is spent all the same.
		return SignInResult{}, b.refuse(ctx, password)
	}
	if err != nil {
		return SignInResult{}, err
	}
	matches, rehash, err := b.passwords.Verify(ctx, claimed.hash, password)
	if errors.Is(err, ErrPasswordFormat) {
		return SignInResult{}, fmt.Errorf("check password of account %s: %w", account.ID, err)
	}
	if err != nil {
		return SignInResult{}, err
	}
	if !matches {
		return SignInResult{}, ErrInvalidCredentials
	}
	var rehashed string
	if rehash {
		if rehashed, err = b.passwords.Hash(ctx, password); err != nil {
			return SignInResult{}, err
		}
	}
	var result SignInResult
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		result = SignInResult{}
		queries := b.queries.WithTx(tx)
		// The account before its password, as a reset and the settings lock them.
		if err := queries.ShareAccountForSignIn(ctx, account.ID); err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		// A reset since the hash was read has changed it: this sign-in opens no session the reset would not end.
		current, err := queries.LockCredentials(ctx, account.ID)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && current.PasswordHash != claimed.hash) {
			return ErrInvalidCredentials
		}
		if err != nil {
			return fmt.Errorf("lock password: %w", err)
		}
		if rehashed != "" {
			err := queries.RehashPassword(ctx, dbgen.RehashPasswordParams{AccountID: account.ID, PasswordHash: rehashed, CheckedHash: claimed.hash})
			if err != nil {
				return fmt.Errorf("store password with current parameters: %w", err)
			}
		}
		// One set up since the account was looked up asks for its step, too.
		factors, err := queries.GetSecondFactors(ctx, account.ID)
		if err != nil {
			return fmt.Errorf("look up second factors: %w", err)
		}
		if factors.HasTotp || factors.HasPasskeys {
			// The right password is no failure, and must not lock out the step that follows; the failures before it
			// stay counted until that step ends them.
			if err := claimed.release(ctx, queries); err != nil {
				return err
			}
			result.OneTimeCodes, result.Passkeys = factors.HasTotp, factors.HasPasskeys
			result.SecondStep, err = b.sealSecondStep(account.ID, current.ChangedAt)
			return err
		}
		result.SessionToken, result.Browser, err = b.signedIn(ctx, queries, claimed)
		return err
	})
	if err != nil {
		return SignInResult{}, err
	}
	return result, nil
}

// signedIn ends a sign-in whose last factor fit, in the transaction that holds the account: the count starts over, the
// browser gets a session, and the account is known in it.
func (b *BuiltIn) signedIn(ctx context.Context, queries *dbgen.Queries, claimed attempt) (session, browser string, err error) {
	if err := claimed.succeeded(ctx, queries); err != nil {
		return "", "", err
	}
	if session, err = b.sessions.startOwn(ctx, queries, claimed.account); err != nil {
		return "", "", err
	}
	browser, err = b.remember(ctx, queries, claimed.account)
	return session, browser, err
}

// refuse spends the time a password check takes, against the stand-in, and answers ErrInvalidCredentials.
func (b *BuiltIn) refuse(ctx context.Context, password string) error {
	if _, _, err := b.passwords.Verify(ctx, "", password); err != nil {
		return err
	}
	return ErrInvalidCredentials
}

func (b *BuiltIn) sealSecondStep(accountID uuid.UUID, changed time.Time) (string, error) {
	payload, err := json.Marshal(secondStep{AccountID: accountID, Expires: b.now().Add(SecondStepLifetime).Unix(), Changed: changed.UnixMicro()})
	if err != nil {
		return "", err
	}
	return encodeSealed(b.box.Seal(purposeSecondStep, payload)), nil
}

// openSecondStep returns the step between password and second factor that sealed carries, unless it is over.
func (b *BuiltIn) openSecondStep(sealed string) (secondStep, error) {
	opened, ok := openSealed(b.box, purposeSecondStep, sealed)
	var step secondStep
	if !ok || json.Unmarshal(opened, &step) != nil || b.now().Unix() >= step.Expires {
		return secondStep{}, ErrSecondStepExpired
	}
	return step, nil
}

// SecondStep checks the one-time code, or a recovery code, of the sign-in that sealed carries
// (docs/specification.md 5.3). An account whose only second factor are passkeys takes a recovery code alone.
func (b *BuiltIn) SecondStep(ctx context.Context, sealed, code string) (_ SignInResult, err error) {
	defer b.countRefusal(&err)
	return b.completeSecondStep(ctx, sealed, func(queries *dbgen.Queries, accountID uuid.UUID) (secondFactorCheck, error) {
		factor, err := queries.LockSecondFactor(ctx, accountID)
		oneTimeCodes := err == nil
		if errors.Is(err, pgx.ErrNoRows) {
			passkeys, err := queries.LockPasskeys(ctx, accountID)
			if err != nil {
				return nil, fmt.Errorf("load passkeys: %w", err)
			}
			if len(passkeys) == 0 {
				// Removed meanwhile, or the account is gone: the sign-in starts again.
				return nil, ErrSecondStepExpired
			}
		} else if err != nil {
			return nil, fmt.Errorf("load one-time codes: %w", err)
		}
		return func() error {
			if normalized := NormalizeRecoveryCode(code); LooksLikeRecoveryCode(normalized) {
				used, err := queries.UseRecoveryCode(ctx, dbgen.UseRecoveryCodeParams{AccountID: accountID, CodeHash: HashRecoveryCode(accountID, normalized)})
				if err != nil {
					return fmt.Errorf("use recovery code: %w", err)
				}
				if used != 1 {
					return ErrInvalidCredentials
				}
				return nil
			}
			if !oneTimeCodes {
				return ErrInvalidCredentials
			}
			secretKey, err := b.box.Open(PurposeTOTPSecret, factor.Secret)
			if err != nil {
				// Sealed with a key that a rotation has removed since: only a recovery code still signs in.
				slog.WarnContext(ctx, "secret of one-time codes cannot be opened", "accountId", accountID)
				return ErrInvalidCredentials
			}
			matched, ok := MatchTOTP(secretKey, code, b.now(), factor.LastStep)
			if !ok {
				return ErrInvalidCredentials
			}
			err = queries.NoteOneTimeCodeStep(ctx, dbgen.NoteOneTimeCodeStepParams{
				AccountID: accountID, LastStep: matched, Secret: b.box.Seal(PurposeTOTPSecret, secretKey),
			})
			if err != nil {
				return fmt.Errorf("note one-time code: %w", err)
			}
			return nil
		}, nil
	})
}

// secondFactorCheck checks what somebody presented as the second factor of an account; ErrInvalidCredentials refuses it.
type secondFactorCheck func() error

// completeSecondStep ends the sign-in that sealed carries with a session, once a second factor of its account holds.
// load locks the factor and returns its check, or ErrSecondStepExpired if the account has it no more; it may run twice
// (db.InTx). Each attempt counts toward the lockout before it is checked, on the same counter as the password's, in the
// transaction that holds the factor, so that attempts at once take their turns and see the count.
func (b *BuiltIn) completeSecondStep(ctx context.Context, sealed string, load func(*dbgen.Queries, uuid.UUID) (secondFactorCheck, error)) (SignInResult, error) {
	step, err := b.openSecondStep(sealed)
	if err != nil {
		return SignInResult{}, err
	}
	var result SignInResult
	// A refusal is no error of the transaction: what it counted and used up stays.
	var refused error
	refuse := func(err error) error {
		if errors.Is(err, ErrInvalidCredentials) || errors.Is(err, ErrSecondStepExpired) {
			refused = err
			return nil
		}
		return err
	}
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		result, refused = SignInResult{}, nil
		queries := b.queries.WithTx(tx)
		// The account, then the second factor, then the password's row: the order in which a reset and the settings lock.
		if err := queries.ShareAccountForSignIn(ctx, step.AccountID); err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		check, err := load(queries, step.AccountID)
		if err != nil {
			return refuse(err)
		}
		claimed, err := b.claimAttempt(ctx, queries, step.AccountID)
		if errors.Is(err, errNoAttempt) {
			return refuse(ErrInvalidCredentials)
		}
		if err != nil {
			return err
		}
		if claimed.changed.UnixMicro() != step.Changed {
			// The password changed since the first step.
			return refuse(ErrSecondStepExpired)
		}
		if err := check(); err != nil {
			return refuse(err)
		}
		result.SessionToken, result.Browser, err = b.signedIn(ctx, queries, claimed)
		return err
	})
	if err != nil {
		return SignInResult{}, err
	}
	if refused != nil {
		return SignInResult{}, refused
	}
	return result, nil
}

// PurposeTOTPSecret seals the secret of one-time codes in the database (secret.Box).
const PurposeTOTPSecret = "totp-secret"

// RequestReset asks for a link to reset the password of the account with this address. The answer is the same
// whether it has one or not; only an account gets an email.
func (b *BuiltIn) RequestReset(ctx context.Context, email, language string) error {
	email, err := checkAddress(email)
	if err != nil {
		return err
	}
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		account, err := lockMailAccount(ctx, queries, email)
		if err != nil {
			return err
		}
		allowed, err := queries.CountEmailSend(ctx, addressHash(email))
		if err != nil {
			return fmt.Errorf("count email: %w", err)
		}
		if account == nil || !allowed {
			return nil
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		err = queries.RequestAccountLink(ctx, dbgen.RequestAccountLinkParams{
			ID: id, Purpose: LinkResetPassword, AccountID: &account.ID, Email: account.Email,
			Locale: locale.Resolve(account.Locale, mailLanguage(language)), ExpiresAt: b.now().Add(LinkLifetime),
		})
		if err != nil {
			return fmt.Errorf("request reset link: %w", err)
		}
		return b.queue(ctx, tx, SignInLinkArgs{LinkID: id})
	})
}

// lockMailAccount returns the account that carries an address, locked before its links, or nil. The address counts as it
// is under the lock: an account that got another one while this waited has removed its links, and none may follow to
// the old address. Nor does one follow for an account that took the address in that moment, which this has not locked;
// whoever asks again gets it.
func lockMailAccount(ctx context.Context, queries *dbgen.Queries, email string) (*dbgen.GetMailAccountByEmailRow, error) {
	// An address without an account goes the same way with no ID, which locks nothing: the round trips an account costs.
	found, err := queries.GetMailAccountByEmail(ctx, email)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("look up account: %w", err)
	}
	if err := queries.LockAccountLinks(ctx, found.ID); err != nil {
		return nil, fmt.Errorf("lock links: %w", err)
	}
	account, err := queries.GetMailAccountByEmail(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && account.ID != found.ID) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("look up account again: %w", err)
	}
	return &account, nil
}

// PasswordResult is what setting a password through a link did.
type PasswordResult struct {
	// SessionToken is set when the link signed the person in: registering, or a password set for an account somebody
	// else created. A reset signs nobody in, so that a second factor is not passed over; nor does a password set for an
	// account that got one meanwhile.
	SessionToken string
	// Reset reports a password reset: every session of the account ended.
	Reset bool
	// Browser is the value of BrowserCookie: whoever set the password through the link is known in this browser, after a
	// reset too, or the lockout that others cause would keep them out right after it.
	Browser string
}

// SetPassword sets the password through a link from an email (docs/specification.md 5.3). The password is checked
// before the link is used up, so that a typo does not cost the link.
func (b *BuiltIn) SetPassword(ctx context.Context, token, password string) (PasswordResult, error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return PasswordResult{}, ErrLinkInvalid
	}
	link, err := b.queries.PeekEmailLink(ctx, hash)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !passwordPurpose(link.Purpose)) {
		return PasswordResult{}, ErrLinkInvalid
	}
	if err != nil {
		return PasswordResult{}, fmt.Errorf("look up link: %w", err)
	}
	var name string
	if link.AccountID != nil {
		// No row for an account whose deletion has begun: then no session starts below.
		owner, err := b.queries.GetPasswordOwner(ctx, *link.AccountID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return PasswordResult{}, fmt.Errorf("load account: %w", err)
		}
		name = owner.Name
	}
	if err := b.checkPassword("password", password, link.Email, name); err != nil {
		return PasswordResult{}, err
	}
	passwordHash, err := b.passwords.Hash(ctx, password)
	if err != nil {
		return PasswordResult{}, err
	}
	var accountID uuid.UUID
	var result PasswordResult
	var ended []uuid.UUID
	var guarded bool
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		result, ended, guarded = PasswordResult{}, nil, false
		queries := b.queries.WithTx(tx)
		if link.AccountID != nil {
			if err := queries.LockAccountLinks(ctx, *link.AccountID); err != nil {
				return fmt.Errorf("lock links: %w", err)
			}
		}
		taken, err := queries.TakeEmailLink(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			// Used or run out between the look and now.
			return ErrLinkInvalid
		}
		if err != nil {
			return fmt.Errorf("take link: %w", err)
		}
		switch taken.Purpose {
		case LinkRegister:
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			accountID, err = queries.CreateBuiltInAccount(ctx, dbgen.CreateBuiltInAccountParams{ID: id, Email: taken.Email})
			if errors.Is(err, pgx.ErrNoRows) {
				// Another way gave the address an account meanwhile: this link no longer creates one.
				return ErrLinkInvalid
			}
			if err != nil {
				return fmt.Errorf("create account: %w", err)
			}
		case LinkSetPassword, LinkResetPassword:
			if taken.AccountID == nil {
				return ErrLinkInvalid
			}
			accountID = *taken.AccountID
		default:
			return ErrLinkInvalid
		}
		if err := queries.SetPassword(ctx, dbgen.SetPasswordParams{AccountID: accountID, PasswordHash: passwordHash}); err != nil {
			return fmt.Errorf("store password: %w", err)
		}
		if result.Browser, err = b.rememberOnly(ctx, queries, accountID); err != nil {
			return err
		}
		if taken.Purpose == LinkSetPassword {
			// A second factor set up since the link went: the email alone must not pass over it (as ConfirmIdentity).
			if guarded, err = queries.AccountHasSecondFactor(ctx, accountID); err != nil {
				return fmt.Errorf("look up second factors: %w", err)
			}
		}
		if taken.Purpose == LinkRegister {
			return nil
		}
		if taken.Purpose == LinkSetPassword {
			// A first password ends the connections like every new one, as in the settings (ChangePassword).
			return endConnectionsTx(ctx, tx, accountID, nil, true)
		}
		result.Reset = true
		// A link the account asked for before, such as one to a new address, does not outlive the reset.
		if err := queries.DeleteAccountLinks(ctx, &accountID); err != nil {
			return fmt.Errorf("remove links: %w", err)
		}
		if ended, err = b.sessions.endAllTx(ctx, tx, accountID); err != nil {
			return err
		}
		if err := endConnectionsTx(ctx, tx, accountID, nil, true); err != nil {
			return err
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticePasswordChanged})
	})
	if err != nil {
		return PasswordResult{}, err
	}
	if result.Reset {
		b.sessions.announceEnded(ctx, ended)
		return result, nil
	}
	if guarded {
		return result, nil
	}
	result.SessionToken, err = b.sessions.StartOwn(ctx, accountID)
	if err != nil {
		return PasswordResult{}, err
	}
	return result, nil
}

func passwordPurpose(purpose string) bool {
	return purpose == LinkRegister || purpose == LinkSetPassword || purpose == LinkResetPassword
}

// encodeSealed writes what secret.Box sealed as a cookie value.
func encodeSealed(sealed []byte) string {
	return base64.RawURLEncoding.EncodeToString(sealed)
}

// openSealed opens a cookie value that encodeSealed wrote for purpose.
func openSealed(box *secret.Box, purpose, value string) ([]byte, bool) {
	sealed, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil, false
	}
	opened, err := box.Open(purpose, sealed)
	return opened, err == nil
}
