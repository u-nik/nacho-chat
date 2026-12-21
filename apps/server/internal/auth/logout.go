package auth

import (
	"context"
	"errors"
	"time"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// ProviderLogoutArgs ends a session at Keycloak after it has ended here. api inserts the job in the
// transaction that deletes the session; worker repeats it until Keycloak has answered.
type ProviderLogoutArgs struct {
	// RefreshToken is sealed exactly as it was in the sessions table.
	RefreshToken []byte `json:"refreshToken"`
}

func (ProviderLogoutArgs) Kind() string { return "identity_provider_logout" }

type ProviderLogoutWorker struct {
	river.WorkerDefaults[ProviderLogoutArgs]
	idp IdentityProvider
	box *secret.Box
}

func NewProviderLogoutWorker(idp IdentityProvider, box *secret.Box) *ProviderLogoutWorker {
	return &ProviderLogoutWorker{idp: idp, box: box}
}

func (w *ProviderLogoutWorker) Timeout(*river.Job[ProviderLogoutArgs]) time.Duration {
	return 2 * idpTimeout
}

func (w *ProviderLogoutWorker) Work(ctx context.Context, job *river.Job[ProviderLogoutArgs]) error {
	// A session of Nacho's own has no sign-in at a provider; a pod of the previous release still queues the job for
	// it when it signs one out.
	if ownSession(job.Args.RefreshToken) {
		return nil
	}
	if w.idp == nil {
		// No provider is configured any more: there is nobody to end the sign-in at.
		return river.JobCancel(errors.New("no identity provider to end the session at"))
	}
	refreshToken, err := w.box.Open(purposeRefreshToken, job.Args.RefreshToken)
	if err != nil {
		// No key here opens it: a key exchange skipped a step or dropped the old key too early (secret.Box).
		// The job is tried again, which helps as soon as the key is back.
		return errors.New("refresh token of ended session cannot be opened")
	}
	ctx, cancel := context.WithTimeout(ctx, idpTimeout)
	defer cancel()
	return w.idp.Logout(ctx, string(refreshToken))
}
