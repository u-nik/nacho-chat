package api

import (
	"context"
	"errors"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// Account security in the settings (docs/specification.md 5.3, phase 3): only a signed-in person.

// signedIn returns the session of the request and the built-in sign-in.
func (s *Server) signedIn(ctx context.Context) (auth.Identity, *auth.BuiltIn, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok || identity.Token != nil {
		return auth.Identity{}, nil, apierror.Unauthenticated()
	}
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return auth.Identity{}, nil, err
	}
	return identity, builtIn, nil
}

// signedInWithPassword is signedIn where people sign in with a password of Nacho's own: the password and the one-time
// codes, which only follow it, do not exist where only providers sign in.
func (s *Server) signedInWithPassword(ctx context.Context) (auth.Identity, *auth.BuiltIn, error) {
	identity, builtIn, err := s.signedIn(ctx)
	if err == nil && !builtIn.PasswordSignIn() {
		return auth.Identity{}, nil, apierror.NotFound()
	}
	return identity, builtIn, err
}

// securityError turns the errors of a change of credentials into the codes of the API.
func securityError(err error) error {
	switch {
	case errors.Is(err, auth.ErrReauthenticationRequired):
		return apierror.ReauthenticationRequired()
	case errors.Is(err, auth.ErrLastWayIn):
		return apierror.LastWayIn()
	}
	return signInError(err)
}

func password(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func (s *Server) GetAccountSecurity(ctx context.Context, _ openapi.GetAccountSecurityRequestObject) (openapi.GetAccountSecurityResponseObject, error) {
	identity, builtIn, err := s.signedIn(ctx)
	if err != nil {
		return nil, err
	}
	security, err := builtIn.Security(ctx, identity.AccountID)
	if err != nil {
		return nil, err
	}
	answer := openapi.GetAccountSecurity200JSONResponse{
		EmailConfirmedAt: security.EmailConfirmedAt,
		Providers:        make([]openapi.LinkedProvider, 0, len(security.Identities)),
	}
	if security.PasswordChangedAt != nil {
		answer.Password = &openapi.PasswordState{ChangedAt: *security.PasswordChangedAt}
	}
	if security.OneTimeCodesSince != nil {
		answer.OneTimeCodes = &openapi.OneTimeCodesState{Since: *security.OneTimeCodesSince, RecoveryCodesLeft: security.RecoveryCodesLeft}
	}
	for _, provider := range security.Identities {
		answer.Providers = append(answer.Providers, openapi.LinkedProvider{Provider: provider.Provider, Since: provider.Since})
	}
	return answer, nil
}

func (s *Server) PutAccountPassword(ctx context.Context, request openapi.PutAccountPasswordRequestObject) (openapi.PutAccountPasswordResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	browser, err := builtIn.ChangePassword(ctx, identity.AccountID, identity.SessionID, password(request.Body.CurrentPassword), request.Body.NewPassword)
	if err != nil {
		return nil, securityError(err)
	}
	setCookie(ctx, auth.NewBrowserCookie(browser))
	return openapi.PutAccountPassword204Response{}, nil
}

func (s *Server) CreateEmailChange(ctx context.Context, request openapi.CreateEmailChangeRequestObject) (openapi.CreateEmailChangeResponseObject, error) {
	identity, builtIn, err := s.signedIn(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	language, _ := ctx.Value(languageKey{}).(string)
	err = builtIn.RequestEmailChange(ctx, identity.AccountID, identity.SessionID, request.Body.Email, password(request.Body.Password), language)
	if err != nil {
		return nil, securityError(err)
	}
	return openapi.CreateEmailChange202Response{}, nil
}

func (s *Server) CreateOneTimeCodeSetup(ctx context.Context, _ openapi.CreateOneTimeCodeSetupRequestObject) (openapi.CreateOneTimeCodeSetupResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	setup, err := builtIn.ProposeOneTimeCodes(ctx, identity.AccountID)
	if err != nil {
		return nil, err
	}
	return openapi.CreateOneTimeCodeSetup200JSONResponse{Secret: setup.Secret, Uri: setup.URI, SetupToken: setup.Token}, nil
}

func (s *Server) PutOneTimeCodes(ctx context.Context, request openapi.PutOneTimeCodesRequestObject) (openapi.PutOneTimeCodesResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	codes, err := builtIn.EnableOneTimeCodes(ctx, identity.AccountID, identity.SessionID, request.Body.SetupToken, request.Body.Code, password(request.Body.Password))
	if err != nil {
		return nil, securityError(err)
	}
	return openapi.PutOneTimeCodes200JSONResponse{RecoveryCodes: codes}, nil
}

func (s *Server) DeleteOneTimeCodes(ctx context.Context, request openapi.DeleteOneTimeCodesRequestObject) (openapi.DeleteOneTimeCodesResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if err := builtIn.DisableOneTimeCodes(ctx, identity.AccountID, identity.SessionID, password(request.Body.Password)); err != nil {
		return nil, securityError(err)
	}
	return openapi.DeleteOneTimeCodes204Response{}, nil
}

func (s *Server) CreateRecoveryCodes(ctx context.Context, request openapi.CreateRecoveryCodesRequestObject) (openapi.CreateRecoveryCodesResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	codes, err := builtIn.RenewRecoveryCodes(ctx, identity.AccountID, identity.SessionID, password(request.Body.Password))
	if err != nil {
		return nil, securityError(err)
	}
	return openapi.CreateRecoveryCodes200JSONResponse{RecoveryCodes: codes}, nil
}

func (s *Server) CreateIdentityLink(ctx context.Context, request openapi.CreateIdentityLinkRequestObject) (openapi.CreateIdentityLinkResponseObject, error) {
	identity, builtIn, err := s.signedIn(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	intent, err := builtIn.RequestIdentityLink(ctx, identity.AccountID, identity.SessionID, request.Body.Provider, password(request.Body.Password))
	if err != nil {
		return nil, securityError(err)
	}
	setCookie(ctx, hostCookie(auth.LinkIntentCookie, intent, int(auth.LinkIntentLifetime.Seconds())))
	return openapi.CreateIdentityLink204Response{}, nil
}

func (s *Server) DeleteAccountIdentity(ctx context.Context, request openapi.DeleteAccountIdentityRequestObject) (openapi.DeleteAccountIdentityResponseObject, error) {
	identity, builtIn, err := s.signedIn(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if err := builtIn.UnlinkIdentity(ctx, identity.AccountID, identity.SessionID, request.Provider, password(request.Body.Password)); err != nil {
		return nil, securityError(err)
	}
	return openapi.DeleteAccountIdentity204Response{}, nil
}
