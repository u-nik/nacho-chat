package auth

import (
	"bytes"
	"context"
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
	worker := NewProviderLogoutWorker(nil, box)
	for _, token := range [][]byte{nil, {}} {
		if err := worker.Work(context.Background(), &river.Job[ProviderLogoutArgs]{Args: ProviderLogoutArgs{RefreshToken: token}}); err != nil {
			t.Errorf("token %v: %v", token, err)
		}
	}
}
