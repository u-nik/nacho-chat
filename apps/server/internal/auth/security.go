package auth

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Account security in the settings (docs/specification.md 5.3, phase 3): changing the password and the address,
// setting up and removing one-time codes and recovery codes (passkeys: passkeys.go). Whatever changes credentials asks
// for the password, or for a fresh sign-in where the account has none; a wrong password counts toward the lockout as at
// the sign-in.

const (
	// LinkChangeEmail is the purpose of the link that confirms a new address.
	LinkChangeEmail = "change_email"
	// freshSignIn is how recent the sign-in of a session must be to change credentials without a password.
	freshSignIn = 10 * time.Minute
	// setupLifetime is how long a proposed secret of one-time codes holds before it is confirmed with a code.
	setupLifetime = 10 * time.Minute
	purposeSetup  = "one-time-code-setup"
	recoveryCodes = 10
	totpIssuer    = "Nacho"
)

// ErrReauthenticationRequired means a change of credentials needs the password, or a fresh sign-in where there is none.
var ErrReauthenticationRequired = errors.New("auth: sign in again to change this")

// Security is what the settings show of the sign-in of an account, no secret among it.
type Security struct {
	EmailConfirmedAt  time.Time
	PasswordChangedAt *time.Time
	OneTimeCodesSince *time.Time
	Passkeys          []Passkey
	RecoveryCodesLeft int
	Identities        []LinkedProvider
}

// LinkedProvider is a link of the account to an identity provider (phase 4).
type LinkedProvider struct {
	Provider string
	Since    time.Time
}

// Security returns what the settings show of the sign-in of an account.
func (b *BuiltIn) Security(ctx context.Context, accountID uuid.UUID) (Security, error) {
	row, err := b.queries.GetAccountSecurity(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Security{}, apierror.Unauthenticated()
	}
	if err != nil {
		return Security{}, fmt.Errorf("load security of account: %w", err)
	}
	passkeys, err := b.queries.ListPasskeys(ctx, accountID)
	if err != nil {
		return Security{}, fmt.Errorf("load passkeys of account: %w", err)
	}
	identities, err := b.queries.ListAccountIdentities(ctx, accountID)
	if err != nil {
		return Security{}, fmt.Errorf("load identities of account: %w", err)
	}
	security := Security{
		EmailConfirmedAt:  row.EmailConfirmedAt,
		PasswordChangedAt: row.PasswordChangedAt,
		OneTimeCodesSince: row.OneTimeCodesSince,
		Passkeys:          make([]Passkey, 0, len(passkeys)),
		RecoveryCodesLeft: int(row.RecoveryCodesLeft),
		Identities:        make([]LinkedProvider, 0, len(identities)),
	}
	for _, passkey := range passkeys {
		security.Passkeys = append(security.Passkeys, Passkey{ID: passkey.ID, Name: passkey.Name, AddedAt: passkey.CreatedAt})
	}
	for _, identity := range identities {
		security.Identities = append(security.Identities, LinkedProvider{Provider: identity.Provider, Since: identity.CreatedAt})
	}
	return security, nil
}

// confirmPassword checks the password of an account before a change of its credentials: the attempt counts toward the
// lockout before it is checked, as at the sign-in. An account without a password needs a fresh sign-in of the session
// instead. It returns the hash checked against, or "" for an account without a password.
func (b *BuiltIn) confirmPassword(ctx context.Context, accountID, sessionID uuid.UUID, password string) (string, error) {
	if b.passwordOff {
		// Where people sign in with no password, an old one confirms nothing, and nobody could reset it.
		return "", b.freshSession(ctx, sessionID)
	}
	claimed, err := b.claimAttempt(ctx, b.queries, accountID)
	if errors.Is(err, errNoAttempt) {
		has, err := b.hasPassword(ctx, accountID)
		if err != nil {
			return "", err
		}
		if has {
			// Locked: no password is checked, but the time is spent all the same.
			return "", b.refuse(ctx, password)
		}
		return "", b.freshSession(ctx, sessionID)
	}
	if err != nil {
		return "", err
	}
	matches, _, err := b.passwords.Verify(ctx, claimed.hash, password)
	if err != nil {
		return "", err
	}
	if !matches {
		return "", ErrInvalidCredentials
	}
	if err := claimed.succeeded(ctx, b.queries); err != nil {
		return "", err
	}
	return claimed.hash, nil
}

// Confirmation is what a person has to do before something is allowed in their name.
type Confirmation string

const (
	// ConfirmationNone: they signed in within the last ten minutes.
	ConfirmationNone Confirmation = "none"
	// ConfirmationPassword: they enter their password.
	ConfirmationPassword Confirmation = "password"
	// ConfirmationSignIn: they have no password here and sign in again.
	ConfirmationSignIn Confirmation = "sign_in"
)

// ConfirmationOf says how the person of a session confirms something allowed in their name (confirmPerson).
func (b *BuiltIn) ConfirmationOf(ctx context.Context, accountID, sessionID uuid.UUID) (Confirmation, error) {
	err := b.freshSession(ctx, sessionID)
	if err == nil {
		return ConfirmationNone, nil
	}
	if !errors.Is(err, ErrReauthenticationRequired) {
		return "", err
	}
	if b.passwordOff {
		return ConfirmationSignIn, nil
	}
	has, err := b.hasPassword(ctx, accountID)
	if err != nil {
		return "", err
	}
	if has {
		return ConfirmationPassword, nil
	}
	return ConfirmationSignIn, nil
}

// confirmPerson makes sure that it is the person of the session who allows something in their name: they signed in
// within the last ten minutes, or password is theirs, counted toward the lockout as at the sign-in. It returns the hash
// a password was checked against, or "" where the sign-in confirmed it. None at all counts as no attempt: the page may
// have loaded while the sign-in was recent enough and asked for none.
func (b *BuiltIn) confirmPerson(ctx context.Context, accountID, sessionID uuid.UUID, password string) (string, error) {
	err := b.freshSession(ctx, sessionID)
	if !errors.Is(err, ErrReauthenticationRequired) {
		return "", err
	}
	if password == "" && !b.passwordOff {
		has, err := b.hasPassword(ctx, accountID)
		if err != nil {
			return "", err
		}
		if has {
			return "", ErrPasswordRequired
		}
	}
	return b.confirmPassword(ctx, accountID, sessionID, password)
}

// freshSession says whether the session signed in within the last ten minutes, ErrReauthenticationRequired otherwise.
func (b *BuiltIn) freshSession(ctx context.Context, sessionID uuid.UUID) error {
	started, err := b.queries.GetSessionStart(ctx, sessionID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && b.now().Sub(started) > freshSignIn) {
		return ErrReauthenticationRequired
	}
	if err != nil {
		return fmt.Errorf("load session: %w", err)
	}
	return nil
}

// stillCheckedBy is stillChecked where the password confirmed the change; where people sign in with no password, a
// fresh sign-in confirmed it, and no password is held.
func (b *BuiltIn) stillCheckedBy(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, checked string) error {
	if b.passwordOff {
		return nil
	}
	return stillChecked(ctx, queries, accountID, checked)
}

func (b *BuiltIn) hasPassword(ctx context.Context, accountID uuid.UUID) (bool, error) {
	security, err := b.queries.GetAccountSecurity(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, apierror.Unauthenticated()
	}
	if err != nil {
		return false, fmt.Errorf("load security of account: %w", err)
	}
	return security.PasswordChangedAt != nil, nil
}

// stillChecked holds the password of an account in tx and reports whether it is still the one checked: a reset or
// another change in between makes the change give up.
func stillChecked(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, checked string) error {
	current, err := queries.LockCredentials(ctx, accountID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if checked != "" {
			return ErrInvalidCredentials
		}
		return nil
	case err != nil:
		return fmt.Errorf("lock password: %w", err)
	case current.PasswordHash != checked:
		return ErrInvalidCredentials
	}
	return nil
}

// ChangePassword sets a new password for the account of a session after checking the current one; the other sessions
// of the account end, the one that asks stays, and a notice goes to the address (docs/specification.md 5.3). It returns
// the value of BrowserCookie: the account stays known in the browser that asks, and in no other.
func (b *BuiltIn) ChangePassword(ctx context.Context, accountID, sessionID uuid.UUID, current, next string) (string, error) {
	owner, err := b.queries.GetPasswordOwner(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", apierror.Unauthenticated()
	}
	if err != nil {
		return "", fmt.Errorf("load account: %w", err)
	}
	if err := b.checkPassword("newPassword", next, owner.Email, owner.Name); err != nil {
		return "", err
	}
	checked, err := b.confirmPassword(ctx, accountID, sessionID, current)
	if err != nil {
		return "", err
	}
	hash, err := b.passwords.Hash(ctx, next)
	if err != nil {
		return "", err
	}
	var ended []uuid.UUID
	var browser string
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock links: %w", err)
		}
		if err := stillChecked(ctx, queries, accountID, checked); err != nil {
			return err
		}
		if err := queries.SetPassword(ctx, dbgen.SetPasswordParams{AccountID: accountID, PasswordHash: hash}); err != nil {
			return fmt.Errorf("store password: %w", err)
		}
		if browser, err = b.rememberOnly(ctx, queries, accountID); err != nil {
			return err
		}
		// A link asked for with the old password, such as one to a new address, does not outlive it.
		if err := queries.DeleteAccountLinks(ctx, &accountID); err != nil {
			return fmt.Errorf("remove links: %w", err)
		}
		if ended, err = b.sessions.endOthersTx(ctx, tx, accountID, sessionID); err != nil {
			return err
		}
		if err := endConnectionsTx(ctx, tx, accountID, nil, true); err != nil {
			return err
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticePasswordChanged})
	})
	if err != nil {
		return "", err
	}
	b.sessions.announceEnded(ctx, ended)
	return browser, nil
}

// RequestEmailChange sends a link to a new address after checking the password; the address changes once the link is
// used (ConfirmEmailChange). The answer is the same whether another account carries the address or not: then no link
// goes, and the page cannot tell. The address follows the rules of the registration (registration.domains,
// ConfirmableAddress).
func (b *BuiltIn) RequestEmailChange(ctx context.Context, accountID, sessionID uuid.UUID, email, password, language string) error {
	email, err := checkAddress(email)
	if err != nil {
		return err
	}
	if !ConfirmableAddress(email) {
		fields := &validate.Fields{}
		fields.Add("email", apierror.FieldInvalid)
		return fields.Err()
	}
	if b.registration.Mode == installation.RegistrationDomains && !b.registration.Allows(email) {
		fields := &validate.Fields{}
		fields.Add("email", apierror.FieldNotAllowed)
		return fields.Err()
	}
	current, err := b.queries.GetMailAccount(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return apierror.Unauthenticated()
	}
	if err != nil {
		return fmt.Errorf("load account: %w", err)
	}
	if strings.EqualFold(current.Email, email) {
		fields := &validate.Fields{}
		fields.Add("email", apierror.FieldReserved)
		return fields.Err()
	}
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return err
	}
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock links: %w", err)
		}
		// A reset or a new password since the check wins: it removes the account's links, and this one comes after.
		if err := b.stillCheckedBy(ctx, queries, accountID, checked); err != nil {
			return err
		}
		allowed, err := queries.CountEmailSend(ctx, addressHash(email))
		if err != nil {
			return fmt.Errorf("count email: %w", err)
		}
		_, err = queries.GetAccountIDByEmail(ctx, email)
		if err == nil || !allowed {
			// Another account carries the address, or it got enough mail this hour: nothing goes, the answer is the same.
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("look up address: %w", err)
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		err = queries.RequestAccountLink(ctx, dbgen.RequestAccountLinkParams{
			ID: id, Purpose: LinkChangeEmail, AccountID: &accountID, Email: email,
			Locale: locale.Resolve(current.Locale, mailLanguage(language)), ExpiresAt: b.now().Add(LinkLifetime),
		})
		if err != nil {
			return fmt.Errorf("request link: %w", err)
		}
		return b.queue(ctx, tx, SignInLinkArgs{LinkID: id})
	})
}

// ConfirmEmailChange makes the address a link went to the account's (docs/specification.md 5.3). The other links of
// the account go, sent to an address that is no longer its own, and the old address gets a notice.
func (b *BuiltIn) ConfirmEmailChange(ctx context.Context, token string) error {
	hash, ok := secret.HashToken(token)
	if !ok {
		return ErrLinkInvalid
	}
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		link, err := queries.PeekEmailLink(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && (link.Purpose != LinkChangeEmail || link.AccountID == nil)) {
			return ErrLinkInvalid
		}
		if err != nil {
			return fmt.Errorf("look up link: %w", err)
		}
		if err := queries.LockAccountLinks(ctx, *link.AccountID); err != nil {
			return fmt.Errorf("lock links: %w", err)
		}
		if _, err := queries.TakeEmailLink(ctx, hash); errors.Is(err, pgx.ErrNoRows) {
			return ErrLinkInvalid
		} else if err != nil {
			return fmt.Errorf("take link: %w", err)
		}
		previous, err := queries.ChangeAccountEmail(ctx, dbgen.ChangeAccountEmailParams{ID: *link.AccountID, Email: link.Email})
		if errors.Is(err, pgx.ErrNoRows) || takenMeanwhile(err) {
			// Another account took the address meanwhile, or the account is being deleted.
			return ErrLinkInvalid
		}
		if err != nil {
			return fmt.Errorf("change address: %w", err)
		}
		if err := queries.DeleteAccountLinks(ctx, link.AccountID); err != nil {
			return fmt.Errorf("remove links: %w", err)
		}
		if previous == "" {
			// An account that carried no address has nowhere to send the notice.
			return nil
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		err = queries.QueueEmailNotice(ctx, dbgen.QueueEmailNoticeParams{ID: id, AccountID: *link.AccountID, Email: previous, Kind: NoticeEmailChanged})
		if err != nil {
			return fmt.Errorf("queue notice: %w", err)
		}
		return b.queue(ctx, tx, EmailNoticeArgs{NoticeID: id})
	})
}

// takenMeanwhile reports whether another account took the address in a transaction that ended after this one began.
func takenMeanwhile(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "accounts_email_key"
}

// OneTimeCodeSetup is a proposed secret of one-time codes: what the authenticator app takes, as text and as an
// otpauth address for the QR code, and the sealed proposal that EnableOneTimeCodes takes back with a code.
type OneTimeCodeSetup struct {
	Secret string
	URI    string
	Token  string
}

type setupProposal struct {
	AccountID uuid.UUID `json:"a"`
	Secret    []byte    `json:"s"`
	Expires   int64     `json:"e"`
}

var base32NoPadding = base32.StdEncoding.WithPadding(base32.NoPadding)

// ProposeOneTimeCodes makes a new secret for an authenticator app. Nothing is stored before it is confirmed.
func (b *BuiltIn) ProposeOneTimeCodes(ctx context.Context, accountID uuid.UUID) (OneTimeCodeSetup, error) {
	email, err := b.queries.GetAccountEmail(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return OneTimeCodeSetup{}, apierror.Unauthenticated()
	}
	if err != nil {
		return OneTimeCodeSetup{}, fmt.Errorf("load account: %w", err)
	}
	secret := make([]byte, TOTPSecretBytes)
	if _, err := rand.Read(secret); err != nil {
		return OneTimeCodeSetup{}, err
	}
	payload, err := json.Marshal(setupProposal{AccountID: accountID, Secret: secret, Expires: b.now().Add(setupLifetime).Unix()})
	if err != nil {
		return OneTimeCodeSetup{}, err
	}
	encoded := base32NoPadding.EncodeToString(secret)
	label := url.PathEscape(totpIssuer + ":" + email)
	query := url.Values{"secret": {encoded}, "issuer": {totpIssuer}, "algorithm": {"SHA1"}, "digits": {"6"}, "period": {"30"}}
	return OneTimeCodeSetup{
		Secret: encoded,
		URI:    "otpauth://totp/" + label + "?" + query.Encode(),
		Token:  encodeSealed(b.box.Seal(purposeSetup, payload)),
	}, nil
}

// EnableOneTimeCodes stores the proposed secret once a code of the app proves it holds it, and the password confirms
// the change; one-time codes set up before give way. It returns the new recovery codes, shown once; they replace those
// of the account, also from a passkey.
func (b *BuiltIn) EnableOneTimeCodes(ctx context.Context, accountID, sessionID uuid.UUID, token, code, password string) ([]string, error) {
	opened, ok := openSealed(b.box, purposeSetup, token)
	var proposal setupProposal
	if !ok || json.Unmarshal(opened, &proposal) != nil || proposal.AccountID != accountID || b.now().Unix() >= proposal.Expires {
		fields := &validate.Fields{}
		fields.Add("setupToken", apierror.FieldInvalid)
		return nil, fields.Err()
	}
	step, matched := MatchTOTP(proposal.Secret, code, b.now(), 0)
	if !matched {
		fields := &validate.Fields{}
		fields.Add("code", apierror.FieldInvalid)
		return nil, fields.Err()
	}
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return nil, err
	}
	var codes []string
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := lockSecondFactors(ctx, queries, accountID); err != nil {
			return err
		}
		if err := stillChecked(ctx, queries, accountID, checked); err != nil {
			return err
		}
		err := queries.EnableOneTimeCodes(ctx, dbgen.EnableOneTimeCodesParams{
			AccountID: accountID, Secret: b.box.Seal(PurposeTOTPSecret, proposal.Secret), LastStep: step,
		})
		if err != nil {
			return fmt.Errorf("store one-time codes: %w", err)
		}
		if codes, err = replaceRecoveryCodes(ctx, queries, accountID); err != nil {
			return err
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeSecondFactorChanged})
	})
	if err != nil {
		return nil, err
	}
	return codes, nil
}

// DisableOneTimeCodes removes the one-time codes of an account after checking the password, and the recovery codes with
// them unless it has a passkey.
func (b *BuiltIn) DisableOneTimeCodes(ctx context.Context, accountID, sessionID uuid.UUID, password string) error {
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return err
	}
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := lockSecondFactors(ctx, queries, accountID); err != nil {
			return err
		}
		if err := stillChecked(ctx, queries, accountID, checked); err != nil {
			return err
		}
		removed, err := queries.DeleteOneTimeCodes(ctx, accountID)
		if err != nil {
			return fmt.Errorf("remove one-time codes: %w", err)
		}
		if err := dropUnusedRecoveryCodes(ctx, queries, accountID); err != nil {
			return err
		}
		if removed == 0 {
			return nil
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeSecondFactorChanged})
	})
}

// RenewRecoveryCodes replaces the recovery codes of an account that has a second factor, after checking the password; a
// notice goes to the address.
func (b *BuiltIn) RenewRecoveryCodes(ctx context.Context, accountID, sessionID uuid.UUID, password string) ([]string, error) {
	guarded, err := b.queries.AccountHasSecondFactor(ctx, accountID)
	if err != nil {
		return nil, fmt.Errorf("look up second factors: %w", err)
	}
	if !guarded {
		return nil, apierror.NotFound()
	}
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return nil, err
	}
	var codes []string
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := lockSecondFactors(ctx, queries, accountID); err != nil {
			return err
		}
		guarded, err := queries.AccountHasSecondFactor(ctx, accountID)
		if err != nil {
			return fmt.Errorf("look up second factors: %w", err)
		}
		if !guarded {
			// The last one was removed meanwhile: no recovery codes without a second factor.
			return apierror.NotFound()
		}
		if err := stillChecked(ctx, queries, accountID, checked); err != nil {
			return err
		}
		if codes, err = replaceRecoveryCodes(ctx, queries, accountID); err != nil {
			return err
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeSecondFactorChanged})
	})
	if err != nil {
		return nil, err
	}
	return codes, nil
}

// lockSecondFactors holds the account and with it its second factors in a transaction, before the password's row: the
// order in which the sign-in's second step locks them (completeSecondStep), so that the two wait for each other instead
// of deadlocking. The one-time codes are locked on top: a pod of the previous release holds them without the account.
func lockSecondFactors(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) error {
	if err := queries.LockAccountLinks(ctx, accountID); err != nil {
		return fmt.Errorf("lock account: %w", err)
	}
	if _, err := queries.LockSecondFactor(ctx, accountID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("lock one-time codes: %w", err)
	}
	return nil
}

// dropUnusedRecoveryCodes removes the recovery codes of an account whose last second factor just went: they take the
// place of one and are good for nothing else.
func dropUnusedRecoveryCodes(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) error {
	guarded, err := queries.AccountHasSecondFactor(ctx, accountID)
	if err != nil {
		return fmt.Errorf("look up second factors: %w", err)
	}
	if guarded {
		return nil
	}
	if err := queries.DeleteRecoveryCodes(ctx, accountID); err != nil {
		return fmt.Errorf("remove recovery codes: %w", err)
	}
	return nil
}

// replaceRecoveryCodes makes new recovery codes for an account, stores their hashes and returns them, written in
// groups of five for reading.
func replaceRecoveryCodes(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) ([]string, error) {
	if err := queries.DeleteRecoveryCodes(ctx, accountID); err != nil {
		return nil, fmt.Errorf("remove recovery codes: %w", err)
	}
	codes := make([]string, 0, recoveryCodes)
	for range recoveryCodes {
		raw := make([]byte, recoveryCodeLength)
		if _, err := rand.Read(raw); err != nil {
			return nil, err
		}
		normalized := make([]byte, recoveryCodeLength)
		for i, b := range raw {
			normalized[i] = recoveryAlphabet[int(b)%len(recoveryAlphabet)]
		}
		if err := queries.AddRecoveryCode(ctx, dbgen.AddRecoveryCodeParams{AccountID: accountID, CodeHash: HashRecoveryCode(accountID, string(normalized))}); err != nil {
			return nil, fmt.Errorf("store recovery code: %w", err)
		}
		codes = append(codes, string(normalized[:5])+"-"+string(normalized[5:]))
	}
	return codes, nil
}

// What whoever runs the installation does from the command line (docs/specification.md 5.3), until platform
// administration has pages for it (#41). Each names the account by its address and answers with its ID.

// ErrAccountExists means an account carries the address already.
var ErrAccountExists = errors.New("auth: an account carries the address already")

// ErrNoAccount means no account carries the address.
var ErrNoAccount = errors.New("auth: no account carries the address")

// CreateAccount creates an account for an address, with the address confirmed by whoever runs the installation, and
// sends it a link to set its password: the way in where nobody registers (registration.mode: off).
func (b *BuiltIn) CreateAccount(ctx context.Context, email, language string) (uuid.UUID, error) {
	email, err := checkAddress(email)
	if err != nil {
		return uuid.Nil, err
	}
	if !ConfirmableAddress(email) {
		return uuid.Nil, errors.New("auth: the domain of the address must be ASCII (punycode), and no letter may turn into another in lower case")
	}
	id, err := uuid.NewV7()
	if err != nil {
		return uuid.Nil, err
	}
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		created, err := queries.CreateBuiltInAccount(ctx, dbgen.CreateBuiltInAccountParams{ID: id, Email: email})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrAccountExists
		}
		if err != nil {
			return fmt.Errorf("create account: %w", err)
		}
		linkID, err := uuid.NewV7()
		if err != nil {
			return err
		}
		err = queries.RequestAccountLink(ctx, dbgen.RequestAccountLinkParams{
			ID: linkID, Purpose: LinkSetPassword, AccountID: &created, Email: email, Locale: mailLanguage(language), ExpiresAt: b.now().Add(LinkLifetime),
		})
		if err != nil {
			return fmt.Errorf("request link: %w", err)
		}
		return b.queue(ctx, tx, SignInLinkArgs{LinkID: linkID})
	})
	return id, err
}

// accountOf returns the account that carries an address.
func (b *BuiltIn) accountOf(ctx context.Context, email string) (uuid.UUID, error) {
	// An account that carries no address is nobody's to name: an empty or malformed address names none.
	email, err := checkAddress(email)
	if err != nil {
		return uuid.Nil, err
	}
	id, err := b.queries.GetAccountIDByEmail(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, ErrNoAccount
	}
	if err != nil {
		return uuid.Nil, fmt.Errorf("look up account: %w", err)
	}
	return id, nil
}

// RemoveSecondFactor removes the one-time codes, passkeys and recovery codes of an account whose person lost them, and
// reports whether it had a second factor; a notice goes to the address.
func (b *BuiltIn) RemoveSecondFactor(ctx context.Context, email string) (uuid.UUID, bool, error) {
	accountID, err := b.accountOf(ctx, email)
	if err != nil {
		return uuid.Nil, false, err
	}
	var had bool
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := lockSecondFactors(ctx, queries, accountID); err != nil {
			return err
		}
		removed, err := queries.DeleteOneTimeCodes(ctx, accountID)
		if err != nil {
			return fmt.Errorf("remove one-time codes: %w", err)
		}
		passkeys, err := queries.DeletePasskeys(ctx, accountID)
		if err != nil {
			return fmt.Errorf("remove passkeys: %w", err)
		}
		if err := queries.DeleteRecoveryCodes(ctx, accountID); err != nil {
			return fmt.Errorf("remove recovery codes: %w", err)
		}
		if had = removed+passkeys > 0; !had {
			return nil
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeSecondFactorChanged})
	})
	return accountID, had, err
}

// EndSessions ends every session of an account, its tabs and the desktop app included, and its connected applications,
// and returns how many sessions. The account is known in no browser afterwards.
func (b *BuiltIn) EndSessions(ctx context.Context, email string) (uuid.UUID, int, error) {
	accountID, err := b.accountOf(ctx, email)
	if err != nil {
		return uuid.Nil, 0, err
	}
	var ended []uuid.UUID
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		// The account first, as a new password locks it: a connection that is just being made comes before or after.
		if err := b.queries.WithTx(tx).LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		if err := b.queries.WithTx(tx).DeleteAccountBrowsers(ctx, accountID); err != nil {
			return fmt.Errorf("forget browsers: %w", err)
		}
		var err error
		if ended, err = b.sessions.endAllTx(ctx, tx, accountID); err != nil {
			return err
		}
		return endConnectionsTx(ctx, tx, accountID, nil, false)
	})
	if err != nil {
		return uuid.Nil, 0, err
	}
	b.sessions.announceEnded(ctx, ended)
	return accountID, len(ended), nil
}
