package api

import (
	"context"
	"errors"

	"github.com/go-webauthn/webauthn/protocol"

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

// signedInWithPassword is signedIn where people sign in with a password of Nacho's own: the password and the second
// factors, which only follow it, do not exist where only providers sign in.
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

// optional is a value the request may leave out, such as the password or a cookie; empty without it.
func optional(value *string) string {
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
		EmailConfirmedAt:  security.EmailConfirmedAt,
		Passkeys:          make([]openapi.Passkey, 0, len(security.Passkeys)),
		RecoveryCodesLeft: security.RecoveryCodesLeft,
		Providers:         make([]openapi.LinkedProvider, 0, len(security.Identities)),
	}
	for _, passkey := range security.Passkeys {
		answer.Passkeys = append(answer.Passkeys, passkeyResponse(passkey))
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
	browser, err := builtIn.ChangePassword(ctx, identity.AccountID, identity.SessionID, optional(request.Body.CurrentPassword), request.Body.NewPassword)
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
	err = builtIn.RequestEmailChange(ctx, identity.AccountID, identity.SessionID, request.Body.Email, optional(request.Body.Password), language)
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
	codes, err := builtIn.EnableOneTimeCodes(ctx, identity.AccountID, identity.SessionID, request.Body.SetupToken, request.Body.Code, optional(request.Body.Password))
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
	if err := builtIn.DisableOneTimeCodes(ctx, identity.AccountID, identity.SessionID, optional(request.Body.Password)); err != nil {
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
	codes, err := builtIn.RenewRecoveryCodes(ctx, identity.AccountID, identity.SessionID, optional(request.Body.Password))
	if err != nil {
		return nil, securityError(err)
	}
	return openapi.CreateRecoveryCodes200JSONResponse{RecoveryCodes: codes}, nil
}

func passkeyResponse(passkey auth.Passkey) openapi.Passkey {
	return openapi.Passkey{Id: passkey.ID, Name: passkey.Name, AddedAt: passkey.AddedAt}
}

func passkeyDescriptors(credentials []protocol.CredentialDescriptor) []openapi.PasskeyDescriptor {
	descriptors := make([]openapi.PasskeyDescriptor, 0, len(credentials))
	for _, credential := range credentials {
		descriptor := openapi.PasskeyDescriptor{
			Type: openapi.PasskeyDescriptorTypePublicKey, Id: credential.CredentialID.String(),
			Transports: make([]string, 0, len(credential.Transport)),
		}
		for _, transport := range credential.Transport {
			descriptor.Transports = append(descriptor.Transports, string(transport))
		}
		descriptors = append(descriptors, descriptor)
	}
	return descriptors
}

func (s *Server) CreatePasskeySetup(ctx context.Context, request openapi.CreatePasskeySetupRequestObject) (openapi.CreatePasskeySetupResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	setup, err := builtIn.PreparePasskey(ctx, identity.AccountID, identity.SessionID, optional(request.Body.Password))
	if err != nil {
		return nil, securityError(err)
	}
	options, err := creationOptions(setup.Options)
	if err != nil {
		return nil, err
	}
	return openapi.CreatePasskeySetup200JSONResponse{Options: options, SetupToken: setup.Token}, nil
}

// creationOptions writes the options for making a passkey the way the API describes them.
func creationOptions(from protocol.PublicKeyCredentialCreationOptions) (openapi.PasskeyCreationOptions, error) {
	var options openapi.PasskeyCreationOptions
	handle, ok := from.User.ID.(protocol.URLEncodedBase64)
	if !ok {
		return options, errors.New("handle of a passkey is no binary value")
	}
	options.Challenge = from.Challenge.String()
	options.Rp.Id, options.Rp.Name = from.RelyingParty.ID, from.RelyingParty.Name
	options.User.Id, options.User.Name, options.User.DisplayName = handle.String(), from.User.Name, from.User.DisplayName
	options.AuthenticatorSelection.ResidentKey = string(from.AuthenticatorSelection.ResidentKey)
	options.AuthenticatorSelection.UserVerification = string(from.AuthenticatorSelection.UserVerification)
	options.Attestation = string(from.Attestation)
	options.Timeout = from.Timeout
	options.ExcludeCredentials = passkeyDescriptors(from.CredentialExcludeList)
	options.PubKeyCredParams = make([]openapi.PasskeyAlgorithm, 0, len(from.Parameters))
	for _, parameter := range from.Parameters {
		options.PubKeyCredParams = append(options.PubKeyCredParams, openapi.PasskeyAlgorithm{
			Type: openapi.PasskeyAlgorithmType(parameter.Type), Alg: int(parameter.Algorithm),
		})
	}
	return options, nil
}

func (s *Server) CreatePasskey(ctx context.Context, request openapi.CreatePasskeyRequestObject) (openapi.CreatePasskeyResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	answer := auth.PasskeyAttestation{
		ID: request.Body.Credential.Id, ClientDataJSON: request.Body.Credential.ClientDataJSON,
		AttestationObject: request.Body.Credential.AttestationObject,
	}
	if request.Body.Credential.Transports != nil {
		answer.Transports = *request.Body.Credential.Transports
	}
	added, codes, err := builtIn.AddPasskey(ctx, identity.AccountID, identity.SessionID, request.Body.SetupToken, request.Body.Name, answer)
	if err != nil {
		return nil, securityError(err)
	}
	response := openapi.CreatePasskey200JSONResponse{Passkey: passkeyResponse(added)}
	if codes != nil {
		response.RecoveryCodes = &codes
	}
	return response, nil
}

func (s *Server) DeletePasskey(ctx context.Context, request openapi.DeletePasskeyRequestObject) (openapi.DeletePasskeyResponseObject, error) {
	identity, builtIn, err := s.signedInWithPassword(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if err := builtIn.RemovePasskey(ctx, identity.AccountID, identity.SessionID, request.PasskeyId, optional(request.Body.Password)); err != nil {
		return nil, securityError(err)
	}
	return openapi.DeletePasskey204Response{}, nil
}

func (s *Server) CreateIdentityLink(ctx context.Context, request openapi.CreateIdentityLinkRequestObject) (openapi.CreateIdentityLinkResponseObject, error) {
	identity, builtIn, err := s.signedIn(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	intent, err := builtIn.RequestIdentityLink(ctx, identity.AccountID, identity.SessionID, request.Body.Provider, optional(request.Body.Password))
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
	if err := builtIn.UnlinkIdentity(ctx, identity.AccountID, identity.SessionID, request.Provider, optional(request.Body.Password)); err != nil {
		return nil, securityError(err)
	}
	return openapi.DeleteAccountIdentity204Response{}, nil
}
