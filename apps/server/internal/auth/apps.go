package auth

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// The sign-in of the desktop client, which shows the installation in a web view of its own (docs/specification.md
// 5.3). Passkeys and password managers live in the system browser, so the app signs in there. The person confirms on a
// page of the installation that the app may sign in; that gives the app a code for a session of its own, which the app
// exchanges itself. The exchange works like PKCE (RFC 7636): the app sends the SHA-256 of a secret along (challenge)
// and presents the secret itself (verifier) with the code. Whoever catches the code on its way into the app cannot use
// it.

// appCodeLifetime is how long a code holds. Between the browser and the app the person may still confirm that the
// browser opens the app.
const appCodeLifetime = 2 * time.Minute

// ErrInvalidAppCode means that the code of the desktop sign-in is unknown, used up or expired, that the verifier does
// not fit it, that the session it came from has ended, or that a challenge is not one.
var ErrInvalidAppCode = errors.New("auth: invalid code of an app's sign-in")

var (
	// A verifier as RFC 7636 4.1 defines it.
	verifierPattern = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
	// What the app gets back unchanged in the link into the app: at least 128 random bits as URL-safe text. Installed
	// apps send 32 characters (apps/desktop/src-tauri/src/signin.rs); the web client and the app check the same form
	// (apps/web/src/lib/desktop-protocol.ts, apps/desktop/src-tauri/src/links.rs).
	appStatePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{22,128}$`)
)

// appRequest is what an app asks for when it sends the browser to sign in for it.
type appRequest struct {
	// Challenge is the SHA-256 of the app's verifier, as unpadded base64url.
	Challenge string `json:"c"`
	// State comes back to the app unchanged: it takes only the code of a sign-in it started itself.
	State string `json:"s"`
}

// parseAppRequest checks what an app sends along; ok is false for anything an app of this kind cannot have sent.
func parseAppRequest(challenge, state string) (appRequest, bool) {
	if _, ok := challengeBytes(challenge); !ok || !appStatePattern.MatchString(state) {
		return appRequest{}, false
	}
	return appRequest{Challenge: challenge, State: state}, true
}

func challengeBytes(challenge string) ([]byte, bool) {
	raw, err := base64.RawURLEncoding.DecodeString(challenge)
	if err != nil || len(raw) != sha256.Size {
		return nil, false
	}
	return raw, true
}

// IssueAppCode returns the code with which the person hands the desktop app a sign-in from this session, and until
// when it holds; challenge is the SHA-256 of the app's verifier, as unpadded base64url. A session has one code at a
// time: a new one replaces the one before.
func (m *Manager) IssueAppCode(ctx context.Context, sessionID uuid.UUID, challenge string) (string, time.Time, error) {
	raw, ok := challengeBytes(challenge)
	if !ok {
		return "", time.Time{}, ErrInvalidAppCode
	}
	code, hash := secret.NewToken()
	expires := m.now().Add(appCodeLifetime)
	err := m.queries.ReplaceAppSignInCode(ctx, dbgen.ReplaceAppSignInCodeParams{
		CodeHash:  hash,
		SessionID: sessionID,
		Challenge: raw,
		ExpiresAt: expires,
	})
	if err != nil {
		return "", time.Time{}, fmt.Errorf("store code of the desktop sign-in: %w", err)
	}
	return code, expires, nil
}

// StartFromAppCode opens the app's session for a code and the verifier of its challenge and returns the token for the
// cookie. The session belongs to the same sign-in as the one the code came from: where a provider follows it, it renews
// itself with the same refresh token, and when that sign-in ends there, both end (EndByIdentityProvider). The code is
// used up with the first attempt, whatever the attempt brings.
func (m *Manager) StartFromAppCode(ctx context.Context, code, verifier string) (string, error) {
	codeHash, ok := secret.HashToken(code)
	if !ok || !verifierPattern.MatchString(verifier) {
		return "", ErrInvalidAppCode
	}
	taken, err := m.queries.TakeAppSignInCode(ctx, codeHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrInvalidAppCode
	}
	if err != nil {
		return "", fmt.Errorf("take code of the desktop sign-in: %w", err)
	}
	sum := sha256.Sum256([]byte(verifier))
	if !m.now().Before(taken.ExpiresAt) || subtle.ConstantTimeCompare(sum[:], taken.Challenge) != 1 {
		return "", ErrInvalidAppCode
	}
	sessionID, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	token, tokenHash := secret.NewToken()
	_, err = m.queries.CreateSessionFrom(ctx, dbgen.CreateSessionFromParams{
		ID:        sessionID,
		TokenHash: tokenHash,
		FromID:    taken.SessionID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrInvalidAppCode
	}
	if err != nil {
		return "", fmt.Errorf("store session of the desktop app: %w", err)
	}
	return token, nil
}
