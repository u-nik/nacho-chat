//go:build integration

package auth_test

import (
	"context"
	"crypto/sha256"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// connection stores a connected application of an account, allowed in a sign-in through provider, with a refresh token
// and a code not exchanged yet. How one is made through HTTP has its tests in internal/api.
func (f *fixture) connection(t *testing.T, account uuid.UUID, provider, connected, expires string) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	id := uuid.New()
	owner := f.db.Owner(t)
	store := func(statement string, args ...any) {
		t.Helper()
		if _, err := owner.Exec(ctx, statement, args...); err != nil {
			t.Fatalf("store connection: %v", err)
		}
	}
	const application = "https://assistant.example/client"
	hash := func(of string) []byte {
		sum := sha256.Sum256([]byte(of + id.String()))
		return sum[:]
	}
	store(`insert into app_connections (id, account_id, client_id, application, scopes, identity_provider, code_hash, created_at, expires_at)
		values ($1, $2, $3, 'Assistant', '{messages:read}', $4, $5, now() + $6::text::interval, now() + $7::text::interval)`,
		id, account, application, provider, hash("used"), connected, expires)
	store(`insert into app_connection_tokens (token_hash, connection_id, account_id, kind, expires_at)
		values ($1, $2, $3, 'refresh', now() + $4::text::interval)`, hash("refresh"), id, account, expires)
	store(`insert into app_connection_codes (code_hash, account_id, client_id, application, redirect_uri, resource, challenge, scopes, space_ids, identity_provider, expires_at)
		values ($1, $2, $3, 'Assistant', 'https://assistant.example/back', 'https://chat.example/mcp', '\x00', '{messages:read}', '{}', $4, now() + $5::text::interval)`,
		hash("code"), account, application, provider, expires)
	return id
}

// left returns which of the connections are still there, and how many tokens and codes there are.
func (f *fixture) left(t *testing.T, connections ...uuid.UUID) (kept []uuid.UUID, tokens, codes int) {
	t.Helper()
	ctx := context.Background()
	owner := f.db.Owner(t)
	for _, id := range connections {
		var there bool
		if err := owner.QueryRow(ctx, "select exists (select from app_connections where id = $1)", id).Scan(&there); err != nil {
			t.Fatal(err)
		}
		if there {
			kept = append(kept, id)
		}
	}
	if err := owner.QueryRow(ctx, "select (select count(*) from app_connection_tokens), (select count(*) from app_connection_codes)").Scan(&tokens, &codes); err != nil {
		t.Fatal(err)
	}
	return kept, tokens, codes
}

// Whoever unlinks a provider no longer trusts it: what was allowed in a sign-in through it ends, the rest stays.
func TestUnlinkingAProviderEndsTheConnectionsAllowedThroughIt(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	account, session := f.register(t, "both@example.com", "correct horse battery")
	other, _ := f.register(t, "other@example.com", "correct horse battery")
	if err := f.signIn.LinkToAccount(ctx, account, f.trusted, "sub-both"); err != nil {
		t.Fatal(err)
	}
	through := f.connection(t, account, "company", "0", "30 days")
	own := f.connection(t, account, "", "0", "30 days")
	elsewhere := f.connection(t, other, "company", "0", "30 days")
	if err := f.signIn.UnlinkIdentity(ctx, account, f.sessionOf(t, session), "company", "correct horse battery"); err != nil {
		t.Fatalf("UnlinkIdentity: %v", err)
	}
	if kept, tokens, codes := f.left(t, through, own, elsewhere); !slices.Equal(kept, []uuid.UUID{own, elsewhere}) || tokens != 2 || codes != 2 {
		t.Errorf("left are %v with %d tokens and %d codes, want %v", kept, tokens, codes, []uuid.UUID{own, elsewhere})
	}
}

// A provider that ends one sign-in ends no application, as signing out does not; one that ends everything of a person
// ends what they allowed in a sign-in through it.
func TestAProviderThatEndsAPersonEndsTheirConnections(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	account, _ := f.register(t, "both@example.com", "correct horse battery")
	other, _ := f.register(t, "other@example.com", "correct horse battery")
	if err := f.signIn.LinkToAccount(ctx, account, f.trusted, "sub-both"); err != nil {
		t.Fatal(err)
	}
	through := f.connection(t, account, "company", "0", "30 days")
	own := f.connection(t, account, "", "0", "30 days")
	elsewhere := f.connection(t, other, "company", "0", "30 days")
	for _, step := range []struct {
		report auth.LogoutToken
		left   []uuid.UUID
	}{
		{auth.LogoutToken{Subject: "sub-both", SessionID: "one-sid"}, []uuid.UUID{through, own, elsewhere}},
		{auth.LogoutToken{Subject: "nobody"}, []uuid.UUID{through, own, elsewhere}},
		{auth.LogoutToken{Subject: "sub-both"}, []uuid.UUID{own, elsewhere}},
	} {
		if err := f.manager.EndByIdentityProvider(ctx, "company", step.report); err != nil {
			t.Fatalf("%+v: %v", step.report, err)
		}
		if left, _, codes := f.left(t, through, own, elsewhere); !slices.Equal(left, step.left) || codes != len(step.left) {
			t.Errorf("after %+v: left are %v with %d codes, want %v", step.report, left, codes, step.left)
		}
	}
}

func TestTheOperatorEndsConnectionsWithTheSessions(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	account, _ := f.register(t, "ada@example.com", "correct horse battery")
	other, _ := f.register(t, "other@example.com", "correct horse battery")
	ended := f.connection(t, account, "", "0", "30 days")
	kept := f.connection(t, other, "", "0", "30 days")
	if _, _, err := f.signIn.EndSessions(context.Background(), "ada@example.com"); err != nil {
		t.Fatalf("EndSessions: %v", err)
	}
	if left, tokens, codes := f.left(t, ended, kept); !slices.Equal(left, []uuid.UUID{kept}) || tokens != 1 || codes != 1 {
		t.Errorf("left are %v with %d tokens and %d codes, want %v", left, tokens, codes, kept)
	}
}

// The hourly job removes what has run out, a bounded number at a time, and leaves the rest.
func TestConnectionsThatRanOutAreRemoved(t *testing.T) {
	t.Parallel()
	f := newProviders(t, installation.Registration{})
	ctx := context.Background()
	account, _ := f.register(t, "ada@example.com", "correct horse battery")
	first := f.connection(t, account, "", "-91 days", "-2 hours")
	second := f.connection(t, account, "", "-40 days", "-1 hour")
	kept := f.connection(t, account, "", "-10 days", "1 hour")
	queries := dbgen.New(f.db.Pool)
	for _, want := range []struct {
		removed int32
		left    []uuid.UUID
	}{
		{1, []uuid.UUID{second, kept}},
		{1, []uuid.UUID{kept}},
		{0, []uuid.UUID{kept}},
	} {
		rest := len(want.left)
		removed, err := queries.RemoveExpiredAppConnections(ctx, 1)
		if err != nil {
			t.Fatal(err)
		}
		left, tokens, codes := f.left(t, first, second, kept)
		if removed != want.removed || !slices.Equal(left, want.left) || tokens != rest || codes != rest {
			t.Errorf("removed %d, left %v with %d tokens and %d codes; want %d, %v", removed, left, tokens, codes, want.removed, want.left)
		}
	}
}
