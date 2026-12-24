package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Passkeys (WebAuthn) as a second factor of the built-in sign-in (docs/specification.md 5.3): after the password, a
// passkey takes the place of the one-time code; alone it signs nobody in. The checks of WebAuthn are the library's, what
// a challenge is good for is decided here: it is sealed in a token the browser sends back with the answer, holds for one
// account and one purpose for five minutes, and counts once (used_passkey_challenges).

const (
	// MaxPasskeysPerAccount bounds the passkeys of an account.
	MaxPasskeysPerAccount = 20
	// MaxPasskeyNameLength is how long the name of a passkey may be, in characters.
	MaxPasskeyNameLength = validate.MaxNameLength
	// passkeyChallengeLifetime is how long the browser may take to answer a challenge; it waits no longer either.
	passkeyChallengeLifetime = 5 * time.Minute

	purposePasskeySetup  = "passkey-setup"
	purposePasskeySignIn = "passkey-sign-in"

	// maxPasskeyTransports and maxPasskeyTransportLength bound what the browser says about reaching the authenticator.
	maxPasskeyTransports      = 10
	maxPasskeyTransportLength = 32
	// maxPasskeyValueLength and maxAttestationLength bound the values of an answer as they are sent, in base64url. A new
	// passkey is checked with keys of the sender's choice, which cost more the longer they are.
	maxPasskeyValueLength = 8 << 10
	maxAttestationLength  = 32 << 10
	// maxPublicKeyLength bounds the key each sign-in is checked with, in bytes. It leaves room for keys that hold against
	// quantum computers (2.6 KB); one of RSA with 4096 bits has 0.5 KB.
	maxPublicKeyLength = 4 << 10
)

// errPasskeyRefused means the answer of an authenticator does not fit its challenge, this installation or the account.
var errPasskeyRefused = errors.New("auth: the answer of the passkey does not hold")

// refusedPasskey is errPasskeyRefused with the check of the library that failed, for the log: the browser learns only
// that the passkey was refused.
func refusedPasskey(err error) error {
	return fmt.Errorf("%w: %w", errPasskeyRefused, err)
}

// refusedNewPasskey is the same for a passkey to add. What the library says of an attestation can quote it, down to the
// names in its certificates, so the log gets only the kind of that check; what it says of the page and the challenge
// that were answered is its own text.
func refusedNewPasskey(err error) error {
	reason := "other"
	var failed *protocol.Error
	if errors.As(err, &failed) {
		reason = failed.Type
		if failed.Type == protocol.ErrVerification.Type {
			reason = failed.Details
		}
	}
	return fmt.Errorf("%w: %s", errPasskeyRefused, reason)
}

// Passkeys checks the answers of authenticators for one installation: a passkey belongs to its host name.
type Passkeys struct{ web *webauthn.WebAuthn }

// NewPasskeys returns the checks for the installation at public. It fails for an address passkeys do not work with, such
// as an IP address.
func NewPasskeys(public *urls.Public) (*Passkeys, error) {
	timeout := webauthn.TimeoutConfig{Timeout: passkeyChallengeLifetime, TimeoutUVD: passkeyChallengeLifetime}
	web, err := webauthn.New(&webauthn.Config{
		RPID:          public.Hostname(),
		RPDisplayName: totpIssuer,
		RPOrigins:     public.AllowedOrigins(),
		// Which make an authenticator is does not matter here, so nobody is asked to tell.
		AttestationPreference: protocol.PreferNoAttestation,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			// Kept on the authenticator where it can, as the name passkey promises.
			ResidentKey: protocol.ResidentKeyRequirementPreferred,
			// The password came first: a security key without a PIN is a second factor too.
			UserVerification: protocol.VerificationPreferred,
		},
		// The lifetime of a challenge is in its token, by the clock of the sign-in.
		Timeouts: webauthn.TimeoutsConfig{Login: timeout, Registration: timeout},
	})
	if err != nil {
		return nil, fmt.Errorf("passkeys for %s: %w", public.Hostname(), err)
	}
	return &Passkeys{web: web}, nil
}

// WithPasskeys sets the checks of passkeys and returns b; without them nobody adds or uses one.
func (b *BuiltIn) WithPasskeys(passkeys *Passkeys) *BuiltIn {
	b.passkeys = passkeys
	return b
}

// Passkey is a passkey of an account as the settings show it.
type Passkey struct {
	ID      uuid.UUID
	Name    string
	AddedAt time.Time
}

// PasskeyAttestation is what the browser reports of a passkey an authenticator just made, binary values in base64url.
type PasskeyAttestation struct {
	ID                string
	ClientDataJSON    string
	AttestationObject string
	Transports        []string
}

// PasskeyAssertion is what the browser reports of the answer of a passkey, binary values in base64url.
type PasskeyAssertion struct {
	ID                string
	ClientDataJSON    string
	AuthenticatorData string
	Signature         string
	UserHandle        string
}

// passkeyChallenge is what a challenge is good for, sealed in the token that comes back with the answer. It carries no
// secret of the account.
type passkeyChallenge struct {
	AccountID uuid.UUID `json:"a"`
	Challenge string    `json:"c"`
	Expires   int64     `json:"e"`
	// SessionID is the session that adds a passkey, and Changed when the password it confirmed the change with last
	// changed, 0 for an account without one: a new password ends the challenge. Both stay empty at the sign-in, whose
	// cookie carries as much (secondStep).
	SessionID uuid.UUID `json:"s"`
	Changed   int64     `json:"p"`
}

func (b *BuiltIn) sealChallenge(purpose string, challenge passkeyChallenge) (string, error) {
	challenge.Expires = b.now().Add(passkeyChallengeLifetime).Unix()
	payload, err := json.Marshal(challenge)
	if err != nil {
		return "", err
	}
	return encodeSealed(b.box.Seal(purpose, payload)), nil
}

// openChallenge returns the challenge of a token made for purpose and the account, unless it ran out.
func (b *BuiltIn) openChallenge(purpose, token string, accountID uuid.UUID) (passkeyChallenge, bool) {
	opened, ok := openSealed(b.box, purpose, token)
	var challenge passkeyChallenge
	if !ok || json.Unmarshal(opened, &challenge) != nil || challenge.AccountID != accountID || b.now().Unix() >= challenge.Expires {
		return passkeyChallenge{}, false
	}
	return challenge, true
}

// useChallenge uses a challenge up and reports whether it was still unused.
func useChallenge(ctx context.Context, queries *dbgen.Queries, challenge passkeyChallenge) (bool, error) {
	hash := sha256.Sum256([]byte(challenge.Challenge))
	used, err := queries.UsePasskeyChallenge(ctx, dbgen.UsePasskeyChallengeParams{ChallengeHash: hash[:], ExpiresAt: time.Unix(challenge.Expires, 0)})
	if err != nil {
		return false, fmt.Errorf("use challenge: %w", err)
	}
	return used == 1, nil
}

// passkeyUser is an account as the library sees it. The handle an authenticator keeps is the account's ID, never the
// address; the address is what the authenticator shows the person.
type passkeyUser struct {
	id          uuid.UUID
	email       string
	credentials []webauthn.Credential
}

func (u passkeyUser) WebAuthnID() []byte                         { return u.id[:] }
func (u passkeyUser) WebAuthnName() string                       { return u.email }
func (u passkeyUser) WebAuthnDisplayName() string                { return u.email }
func (u passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.credentials }

func transportsOf(names []string) []protocol.AuthenticatorTransport {
	transports := make([]protocol.AuthenticatorTransport, 0, len(names))
	for _, name := range names {
		transports = append(transports, protocol.AuthenticatorTransport(name))
	}
	return transports
}

// passkeyCredentials returns the passkeys of an account as the browser is told to look for them.
func (b *BuiltIn) passkeyCredentials(ctx context.Context, accountID uuid.UUID) ([]webauthn.Credential, error) {
	rows, err := b.queries.ListPasskeyCredentials(ctx, accountID)
	if err != nil {
		return nil, fmt.Errorf("list passkeys: %w", err)
	}
	credentials := make([]webauthn.Credential, 0, len(rows))
	for _, row := range rows {
		credentials = append(credentials, webauthn.Credential{ID: row.CredentialID, Transport: transportsOf(row.Transports)})
	}
	return credentials, nil
}

// PasskeySetup is what the browser needs to have an authenticator make a passkey, and the sealed challenge that
// AddPasskey takes back with it.
type PasskeySetup struct {
	Options protocol.PublicKeyCredentialCreationOptions
	Token   string
}

// PreparePasskey makes the challenge for a new passkey after checking the password, or a fresh sign-in where the account
// has none: the person confirms the change before the authenticator asks for anything. Nothing is stored.
func (b *BuiltIn) PreparePasskey(ctx context.Context, accountID, sessionID uuid.UUID, password string) (PasskeySetup, error) {
	if b.passkeys == nil {
		return PasskeySetup{}, apierror.NotFound()
	}
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return PasskeySetup{}, err
	}
	var changed int64
	var email string
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		changed = 0
		queries := b.queries.WithTx(tx)
		current, err := queries.LockCredentials(ctx, accountID)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			if checked != "" {
				return ErrInvalidCredentials
			}
		case err != nil:
			return fmt.Errorf("lock password: %w", err)
		case current.PasswordHash != checked:
			// A reset or another change since the check.
			return ErrInvalidCredentials
		default:
			changed = current.ChangedAt.UnixMicro()
		}
		email, err = queries.GetAccountEmail(ctx, accountID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("load account: %w", err)
		}
		return nil
	})
	if err != nil {
		return PasskeySetup{}, err
	}
	credentials, err := b.passkeyCredentials(ctx, accountID)
	if err != nil {
		return PasskeySetup{}, err
	}
	if len(credentials) >= MaxPasskeysPerAccount {
		return PasskeySetup{}, tooManyPasskeys()
	}
	exclude := make([]protocol.CredentialDescriptor, 0, len(credentials))
	for _, credential := range credentials {
		exclude = append(exclude, credential.Descriptor())
	}
	creation, session, err := b.passkeys.web.BeginRegistration(passkeyUser{id: accountID, email: email},
		webauthn.WithCredentialParameters(webauthn.CredentialParametersRecommendedL3()), webauthn.WithExclusions(exclude))
	if err != nil {
		return PasskeySetup{}, fmt.Errorf("prepare passkey: %w", err)
	}
	token, err := b.sealChallenge(purposePasskeySetup, passkeyChallenge{AccountID: accountID, Challenge: session.Challenge, SessionID: sessionID, Changed: changed})
	if err != nil {
		return PasskeySetup{}, err
	}
	return PasskeySetup{Options: creation.Response, Token: token}, nil
}

func tooManyPasskeys() error {
	return apierror.LimitReached(fmt.Sprintf("an account has at most %d passkeys", MaxPasskeysPerAccount))
}

// AddPasskey stores the passkey an authenticator made for a challenge of PreparePasskey. It returns the new recovery
// codes, shown once, if the account had no second factor before; those of an account that has one stay.
func (b *BuiltIn) AddPasskey(ctx context.Context, accountID, sessionID uuid.UUID, token, name string, answer PasskeyAttestation) (Passkey, []string, error) {
	if b.passkeys == nil {
		return Passkey{}, nil, apierror.NotFound()
	}
	fields := &validate.Fields{}
	name = fields.Line("name", name, 1, MaxPasskeyNameLength)
	challenge, ok := b.openChallenge(purposePasskeySetup, token, accountID)
	if !ok || challenge.SessionID != sessionID {
		fields.Add("setupToken", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return Passkey{}, nil, err
	}
	// Used up before the answer is checked, whatever comes of it: checking one costs time, and another challenge takes the
	// password or a fresh sign-in again, within the limit of those requests.
	unused, err := useChallenge(ctx, b.queries, challenge)
	if err != nil {
		return Passkey{}, nil, err
	}
	if !unused {
		return Passkey{}, nil, invalidField("setupToken")
	}
	made, err := b.passkeys.made(accountID, challenge.Challenge, answer)
	if err != nil {
		slog.InfoContext(ctx, "new passkey refused", "requestId", httpx.RequestID(ctx), "error", err)
		return Passkey{}, nil, invalidField("credential")
	}
	id, err := uuid.NewV7()
	if err != nil {
		return Passkey{}, nil, err
	}
	var added dbgen.AddPasskeyRow
	var codes []string
	err = db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		added, codes = dbgen.AddPasskeyRow{}, nil
		queries := b.queries.WithTx(tx)
		if err := queries.LockAccountLinks(ctx, accountID); err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		var changed int64
		current, err := queries.LockCredentials(ctx, accountID)
		switch {
		case err == nil:
			changed = current.ChangedAt.UnixMicro()
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("lock password: %w", err)
		}
		if changed != challenge.Changed {
			return invalidField("setupToken")
		}
		passkeys, err := queries.ListPasskeys(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list passkeys: %w", err)
		}
		if len(passkeys) >= MaxPasskeysPerAccount {
			return tooManyPasskeys()
		}
		guarded, err := queries.AccountHasSecondFactor(ctx, accountID)
		if err != nil {
			return fmt.Errorf("look up second factors: %w", err)
		}
		added, err = queries.AddPasskey(ctx, dbgen.AddPasskeyParams{
			ID: id, AccountID: accountID, CredentialID: made.ID, PublicKey: made.PublicKey, SignCount: int64(made.Authenticator.SignCount),
			BackupEligible: made.Flags.BackupEligible, Transports: usableTransports(answer.Transports), Name: name,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return invalidField("credential")
		}
		if err != nil {
			return fmt.Errorf("store passkey: %w", err)
		}
		if !guarded {
			if codes, err = replaceRecoveryCodes(ctx, queries, accountID); err != nil {
				return err
			}
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeSecondFactorChanged})
	})
	if err != nil {
		return Passkey{}, nil, err
	}
	return Passkey{ID: added.ID, Name: added.Name, AddedAt: added.CreatedAt}, codes, nil
}

func invalidField(name string) error {
	fields := &validate.Fields{}
	fields.Add(name, apierror.FieldInvalid)
	return fields.Err()
}

// usableTransports keeps of what the browser said about reaching an authenticator what is short enough to store; it only
// ever goes back to the browser as a hint.
func usableTransports(names []string) []string {
	usable := make([]string, 0, len(names))
	for _, name := range names {
		if len(usable) == maxPasskeyTransports {
			break
		}
		if name != "" && len(name) <= maxPasskeyTransportLength && validate.Displayable(name) {
			usable = append(usable, name)
		}
	}
	return usable
}

// RemovePasskey removes a passkey of an account after checking the password, and the recovery codes with the last second
// factor.
func (b *BuiltIn) RemovePasskey(ctx context.Context, accountID, sessionID, passkeyID uuid.UUID, password string) error {
	checked, err := b.confirmPassword(ctx, accountID, sessionID, password)
	if err != nil {
		return err
	}
	return db.InTx(ctx, b.pool, func(tx pgx.Tx) error {
		queries := b.queries.WithTx(tx)
		if err := lockSecondFactors(ctx, queries, accountID); err != nil {
			return err
		}
		// Before the password's row, in the order the sign-in's second step locks them.
		if _, err := queries.LockPasskeys(ctx, accountID); err != nil {
			return fmt.Errorf("lock passkeys: %w", err)
		}
		if err := stillChecked(ctx, queries, accountID, checked); err != nil {
			return err
		}
		removed, err := queries.DeletePasskey(ctx, dbgen.DeletePasskeyParams{AccountID: accountID, ID: passkeyID})
		if err != nil {
			return fmt.Errorf("remove passkey: %w", err)
		}
		if removed == 0 {
			return apierror.NotFound()
		}
		if err := dropUnusedRecoveryCodes(ctx, queries, accountID); err != nil {
			return err
		}
		return b.queue(ctx, tx, SignInNoticeArgs{AccountID: accountID, Notice: NoticeSecondFactorChanged})
	})
}

// PasskeyRequest is what the browser needs to ask for a passkey of the account at the sign-in, and the sealed challenge
// that SignInWithPasskey takes back with the answer.
type PasskeyRequest struct {
	Options protocol.PublicKeyCredentialRequestOptions
	Token   string
}

// ChallengePasskeys makes the challenge for the second step of the sign-in that sealed carries.
func (b *BuiltIn) ChallengePasskeys(ctx context.Context, sealed string) (PasskeyRequest, error) {
	if b.passkeys == nil {
		return PasskeyRequest{}, apierror.NotFound()
	}
	step, err := b.openSecondStep(sealed)
	if err != nil {
		return PasskeyRequest{}, err
	}
	credentials, err := b.passkeyCredentials(ctx, step.AccountID)
	if err != nil {
		return PasskeyRequest{}, err
	}
	if len(credentials) == 0 {
		return PasskeyRequest{}, apierror.NotFound()
	}
	assertion, session, err := b.passkeys.web.BeginLogin(passkeyUser{id: step.AccountID, credentials: credentials})
	if err != nil {
		return PasskeyRequest{}, fmt.Errorf("prepare challenge: %w", err)
	}
	token, err := b.sealChallenge(purposePasskeySignIn, passkeyChallenge{AccountID: step.AccountID, Challenge: session.Challenge})
	if err != nil {
		return PasskeyRequest{}, err
	}
	return PasskeyRequest{Options: assertion.Response, Token: token}, nil
}

// SignInWithPasskey checks the answer of a passkey for the sign-in that sealed carries (docs/specification.md 5.3). Like
// a one-time code, each attempt counts toward the lockout before it is checked, in the transaction that holds the
// passkeys of the account: answers at once take their turns, and each sees the counter of the one before.
func (b *BuiltIn) SignInWithPasskey(ctx context.Context, sealed, token string, answer PasskeyAssertion) (_ SignInResult, err error) {
	defer b.countRefusal(&err)
	if b.passkeys == nil {
		return SignInResult{}, apierror.NotFound()
	}
	return b.completeSecondStep(ctx, sealed, func(queries *dbgen.Queries, accountID uuid.UUID) (secondFactorCheck, error) {
		rows, err := queries.LockPasskeys(ctx, accountID)
		if err != nil {
			return nil, fmt.Errorf("load passkeys: %w", err)
		}
		if len(rows) == 0 {
			// Removed meanwhile, or the account is gone: the sign-in starts again.
			return nil, ErrSecondStepExpired
		}
		return func() error {
			challenge, ok := b.openChallenge(purposePasskeySignIn, token, accountID)
			if !ok {
				return ErrInvalidCredentials
			}
			unused, err := useChallenge(ctx, queries, challenge)
			if err != nil {
				return err
			}
			if !unused {
				return ErrInvalidCredentials
			}
			row, counter, err := b.passkeys.answered(accountID, challenge.Challenge, rows, answer)
			if err != nil {
				slog.InfoContext(ctx, "passkey refused at the sign-in", "requestId", httpx.RequestID(ctx), "error", err)
				return ErrInvalidCredentials
			}
			if counter.CloneWarning {
				// Two authenticators may hold the key: the counter of a passkey that keeps one only goes up.
				slog.WarnContext(ctx, "counter of a passkey did not go up; sign-in refused", "accountId", accountID, "passkeyId", row.ID)
				return ErrInvalidCredentials
			}
			if err := queries.NotePasskeyCounter(ctx, dbgen.NotePasskeyCounterParams{ID: row.ID, SignCount: int64(counter.SignCount)}); err != nil {
				return fmt.Errorf("note counter of passkey: %w", err)
			}
			return nil
		}, nil
	})
}

// made checks the passkey an authenticator made for a challenge.
func (p *Passkeys) made(accountID uuid.UUID, challenge string, answer PasskeyAttestation) (*webauthn.Credential, error) {
	var values [3][]byte
	if !decodeAll(values[:2], maxPasskeyValueLength, answer.ID, answer.ClientDataJSON) || !decodeAll(values[2:], maxAttestationLength, answer.AttestationObject) {
		return nil, errPasskeyRefused
	}
	response := protocol.CredentialCreationResponse{PublicKeyCredential: publicKeyCredential(answer.ID, values[0])}
	response.AttestationResponse.ClientDataJSON = values[1]
	response.AttestationResponse.AttestationObject = values[2]
	parsed, err := response.Parse()
	if err != nil {
		return nil, refusedNewPasskey(err)
	}
	if len(parsed.Response.AttestationObject.AuthData.AttData.CredentialPublicKey) > maxPublicKeyLength {
		return nil, fmt.Errorf("%w: its public key is too long", errPasskeyRefused)
	}
	user := passkeyUser{id: accountID}
	credential, err := p.web.CreateCredential(user, webauthn.SessionData{
		Challenge: challenge, UserID: user.WebAuthnID(), UserVerification: p.web.Config.AuthenticatorSelection.UserVerification,
		CredParams: webauthn.CredentialParametersRecommendedL3(),
	}, parsed)
	if err != nil {
		return nil, refusedNewPasskey(err)
	}
	return credential, nil
}

// answered checks the answer of one of an account's passkeys to a challenge. It returns the passkey and the counter the
// authenticator reported.
func (p *Passkeys) answered(accountID uuid.UUID, challenge string, rows []dbgen.LockPasskeysRow, answer PasskeyAssertion) (dbgen.LockPasskeysRow, webauthn.Authenticator, error) {
	var values [5][]byte
	if !decodeAll(values[:], maxPasskeyValueLength, answer.ID, answer.ClientDataJSON, answer.AuthenticatorData, answer.Signature, answer.UserHandle) {
		return dbgen.LockPasskeysRow{}, webauthn.Authenticator{}, errPasskeyRefused
	}
	response := protocol.CredentialAssertionResponse{PublicKeyCredential: publicKeyCredential(answer.ID, values[0])}
	response.AssertionResponse.ClientDataJSON = values[1]
	response.AssertionResponse.AuthenticatorData = values[2]
	response.AssertionResponse.Signature = values[3]
	response.AssertionResponse.UserHandle = values[4]
	parsed, err := response.Parse()
	if err != nil {
		return dbgen.LockPasskeysRow{}, webauthn.Authenticator{}, refusedPasskey(err)
	}
	user := passkeyUser{id: accountID, credentials: make([]webauthn.Credential, 0, len(rows))}
	for _, row := range rows {
		user.credentials = append(user.credentials, webauthn.Credential{
			ID: row.CredentialID, PublicKey: row.PublicKey, Flags: webauthn.CredentialFlags{BackupEligible: row.BackupEligible},
			Authenticator: webauthn.Authenticator{SignCount: uint32(row.SignCount)}, // stored from a uint32
		})
	}
	credential, err := p.web.ValidateLogin(user, webauthn.SessionData{
		Challenge: challenge, UserID: user.WebAuthnID(), UserVerification: p.web.Config.AuthenticatorSelection.UserVerification,
	}, parsed)
	if err != nil {
		return dbgen.LockPasskeysRow{}, webauthn.Authenticator{}, refusedPasskey(err)
	}
	for _, row := range rows {
		if string(row.CredentialID) == string(credential.ID) {
			return row, credential.Authenticator, nil
		}
	}
	return dbgen.LockPasskeysRow{}, webauthn.Authenticator{}, errPasskeyRefused
}

func publicKeyCredential(id string, raw []byte) protocol.PublicKeyCredential {
	return protocol.PublicKeyCredential{Credential: protocol.Credential{ID: id, Type: string(protocol.PublicKeyCredentialType)}, RawID: raw}
}

// decodeAll decodes base64url values into the slots of out and reports whether each was one and no longer than limit.
func decodeAll(out [][]byte, limit int, values ...string) bool {
	for i, value := range values {
		decoded, err := base64.RawURLEncoding.DecodeString(value)
		if err != nil || len(value) > limit {
			return false
		}
		out[i] = decoded
	}
	return true
}
