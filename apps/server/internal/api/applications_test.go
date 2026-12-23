package api

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// Where an installation has no connected applications, nothing of them exists (docs/specification.md 3.30).
func TestWithoutConnectedApplicationsNothingOfThemExists(t *testing.T) {
	server := &Server{}
	signedIn := auth.WithIdentity(context.Background(), auth.Identity{AccountID: uuid.New()})
	for name, call := range map[string]func(context.Context) error{
		"the page that asks": func(ctx context.Context) error {
			_, err := server.GetApplicationRequest(ctx, openapi.GetApplicationRequestRequestObject{})
			return err
		},
		"the list": func(ctx context.Context) error {
			_, err := server.ListConnectedApplications(ctx, openapi.ListConnectedApplicationsRequestObject{})
			return err
		},
		"disconnecting": func(ctx context.Context) error {
			_, err := server.DeleteConnectedApplication(ctx, openapi.DeleteConnectedApplicationRequestObject{ConnectionId: uuid.New()})
			return err
		},
	} {
		for want, ctx := range map[apierror.Code]context.Context{apierror.CodeNotFound: signedIn, apierror.CodeUnauthenticated: context.Background()} {
			var refusal *apierror.Error
			if err := call(ctx); !errors.As(err, &refusal) || refusal.Code != want {
				t.Errorf("%s: %v, want %s", name, err, want)
			}
		}
	}
}
