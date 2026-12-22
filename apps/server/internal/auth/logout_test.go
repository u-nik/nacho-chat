package auth

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// A pod of the previous release queues the sign-out at the provider also for a session of Nacho's own, whose refresh
// token is empty: the job does nothing and succeeds, instead of failing until it runs out of attempts.
func TestTheSignOutAtTheProviderOfASessionOfNachosOwnDoesNothing(t *testing.T) {
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{7}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	worker := NewProviderLogoutWorker(box)
	for _, token := range [][]byte{nil, {}} {
		if err := worker.Work(context.Background(), &river.Job[ProviderLogoutArgs]{Args: ProviderLogoutArgs{RefreshToken: token}}); err != nil {
			t.Errorf("token %v: %v", token, err)
		}
	}
}

// A job a release with Keycloak queued names no provider: Keycloak is gone, so there is nobody to end the session at,
// and the job ends at once instead of failing until it runs out of attempts.
func TestTheSignOutAtKeycloakOfAReleaseBeforeIsCancelled(t *testing.T) {
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{7}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	worker := NewProviderLogoutWorker(box).WithProviders(NewProviders(nil))
	args := ProviderLogoutArgs{RefreshToken: box.Seal(purposeRefreshToken, []byte("keycloak-refresh"))}
	err = worker.Work(context.Background(), &river.Job[ProviderLogoutArgs]{Args: args})
	var cancelled *river.JobCancelError
	if !errors.As(err, &cancelled) {
		t.Errorf("Work: %v, want the job cancelled", err)
	}
}
