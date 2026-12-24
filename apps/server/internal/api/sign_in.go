package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The operations of the built-in sign-in (docs/specification.md 5.3), under /auth/ so that the limit per IP address at
// the Ingress covers them. They need no session and set cookies, which the guard writes once the operation has
// answered (setCookie). Where only identity providers sign people in, what needs a password does not exist: not_found
// (passwordSignIn).

// SignInPaths are the routes of the operations of the tag sign-in; register mounts them next to /api/.
var SignInPaths = []string{
	"GET /auth/captcha",
	"POST /auth/registrations",
	"POST /auth/sign-ins",
	"POST /auth/sign-in-codes",
	"POST /auth/passkey-challenges",
	"POST /auth/sign-in-passkeys",
	"POST /auth/password-resets",
	"POST /auth/passwords",
	"POST /auth/email-confirmations",
	"POST /auth/identity-lookups",
	"POST /auth/identity-rejections",
	"POST /auth/identity-confirmations",
}

const (
	secondStepCookie = "__Host-nacho-sign-in"
	returnCookie     = auth.ReturnCookie
	returnLifetime   = auth.ReturnLifetime
	// The desktop app holds a return address to the same limit (auth.maxReturnToBytes).
	maxReturnToBytes = 2000
)

type cookieJarKey struct{}

// cookieJar collects the cookies an operation sets; the guard writes them to the answer.
type cookieJar struct{ cookies []*http.Cookie }

// write sets the collected cookies on the answer.
func (j *cookieJar) write(w http.ResponseWriter) {
	for _, cookie := range j.cookies {
		http.SetCookie(w, cookie)
	}
}

func setCookie(ctx context.Context, cookie *http.Cookie) {
	if jar, ok := ctx.Value(cookieJarKey{}).(*cookieJar); ok {
		jar.cookies = append(jar.cookies, cookie)
	}
}

func hostCookie(name, value string, maxAge int) *http.Cookie {
	return &http.Cookie{Name: name, Value: value, Path: "/", MaxAge: maxAge, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode}
}

// signInError turns the errors of the built-in sign-in into the codes of the API.
func signInError(err error) error {
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		return apierror.InvalidCredentials()
	case errors.Is(err, auth.ErrSecondStepExpired):
		return apierror.SignInExpired()
	case errors.Is(err, auth.ErrLinkInvalid):
		return apierror.LinkInvalid()
	case errors.Is(err, auth.ErrLinkOtherBrowser):
		return apierror.LinkOtherBrowser()
	case errors.Is(err, auth.ErrCaptcha):
		return apierror.CaptchaFailed()
	case errors.Is(err, auth.ErrRegistrationClosed):
		return apierror.Forbidden()
	case errors.Is(err, auth.ErrAccountDeleted):
		// The account's deletion began between the check and the session.
		return apierror.InvalidCredentials()
	}
	return err
}

func (s *Server) sealReturn(returnTo string) string {
	return auth.SealReturn(s.box, returnTo, time.Now())
}

func (s *Server) openReturn(value string) (string, bool) {
	return auth.OpenReturn(s.box, value, time.Now())
}

func (s *Server) builtInSignIn() (*auth.BuiltIn, error) {
	if s.builtIn == nil {
		return nil, apierror.NotFound()
	}
	return s.builtIn, nil
}

// passwordSignIn is the built-in sign-in where people sign in with a password of Nacho's own; where only providers
// sign in, what needs the password does not exist: not_found.
func (s *Server) passwordSignIn() (*auth.BuiltIn, error) {
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return nil, err
	}
	if !builtIn.PasswordSignIn() {
		return nil, apierror.NotFound()
	}
	return builtIn, nil
}

// linkPending links the identity of a provider that waited, in the cookie __Host-nacho-pending, for the password
// sign-in that started the session of token (docs/specification.md 5.3), and removes the cookie. A failure costs only
// the link.
func (s *Server) linkPending(ctx context.Context, builtIn *auth.BuiltIn, pending *string, token string) {
	if pending == nil {
		return
	}
	setCookie(ctx, hostCookie(auth.PendingIdentityCookie, "", -1))
	if _, err := builtIn.LinkPending(ctx, *pending, token); err != nil {
		slog.WarnContext(ctx, "link pending identity", "requestId", httpx.RequestID(ctx), "error", err)
	}
}

func (s *Server) GetCaptchaChallenge(_ context.Context, _ openapi.GetCaptchaChallengeRequestObject) (openapi.GetCaptchaChallengeResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if builtIn.Captcha() == nil {
		return nil, apierror.NotFound()
	}
	challenge, err := builtIn.Captcha().Challenge()
	if err != nil {
		return nil, err
	}
	var answer openapi.GetCaptchaChallenge200JSONResponse
	answer.Signature = challenge.Signature
	answer.Parameters.Algorithm = openapi.CaptchaChallengeParametersAlgorithm(challenge.Parameters.Algorithm)
	answer.Parameters.Cost = challenge.Parameters.Cost
	answer.Parameters.ExpiresAt = challenge.Parameters.ExpiresAt
	answer.Parameters.KeyLength = challenge.Parameters.KeyLength
	answer.Parameters.KeyPrefix = challenge.Parameters.KeyPrefix
	answer.Parameters.KeySignature = challenge.Parameters.KeySignature
	answer.Parameters.Nonce = challenge.Parameters.Nonce
	answer.Parameters.Salt = challenge.Parameters.Salt
	return answer, nil
}

func (s *Server) CreateRegistration(ctx context.Context, request openapi.CreateRegistrationRequestObject) (openapi.CreateRegistrationResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	language, _ := ctx.Value(languageKey{}).(string)
	if err := builtIn.Register(ctx, request.Body.Email, request.Body.Captcha, language); err != nil {
		return nil, signInError(err)
	}
	if returnTo := request.Body.ReturnTo; returnTo != nil && len(*returnTo) <= maxReturnToBytes {
		if local := urls.LocalPath(*returnTo, ""); local != "" {
			setCookie(ctx, hostCookie(returnCookie, s.sealReturn(local), int(returnLifetime.Seconds())))
		}
	}
	return openapi.CreateRegistration202Response{}, nil
}

func (s *Server) CreateSignIn(ctx context.Context, request openapi.CreateSignInRequestObject) (openapi.CreateSignInResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	result, err := builtIn.SignIn(ctx, request.Body.Email, request.Body.Password)
	if err != nil {
		return nil, signInError(err)
	}
	if result.SecondStep != "" {
		setCookie(ctx, hostCookie(secondStepCookie, result.SecondStep, int(auth.SecondStepLifetime.Seconds())))
		factors := secondFactors(result)
		return openapi.CreateSignIn200JSONResponse{Next: openapi.SignInCode, SecondFactors: &factors}, nil
	}
	s.replaceSession(ctx, result.SessionToken)
	setCookie(ctx, auth.NewBrowserCookie(result.Browser))
	s.linkPending(ctx, builtIn, request.Params.UnderscoreUnderscoreHostNachoPending, result.SessionToken)
	return openapi.CreateSignIn200JSONResponse{Next: openapi.SignInDone}, nil
}

func (s *Server) CreateSignInCode(ctx context.Context, request openapi.CreateSignInCodeRequestObject) (openapi.CreateSignInCodeResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	result, err := builtIn.SecondStep(ctx, optional(request.Params.UnderscoreUnderscoreHostNachoSignIn), request.Body.Code)
	if err != nil {
		return nil, signInError(err)
	}
	s.finishSecondStep(ctx, builtIn, request.Params.UnderscoreUnderscoreHostNachoPending, result)
	return openapi.CreateSignInCode200JSONResponse{Next: openapi.SignInDone}, nil
}

// secondFactors names what the account of a sign-in has for its second step, the passkey first.
func secondFactors(result auth.SignInResult) []openapi.SecondFactor {
	factors := make([]openapi.SecondFactor, 0, 2)
	if result.Passkeys {
		factors = append(factors, openapi.SecondFactorPasskey)
	}
	if result.OneTimeCodes {
		factors = append(factors, openapi.SecondFactorOneTimeCode)
	}
	return factors
}

func (s *Server) CreatePasskeyChallenge(ctx context.Context, request openapi.CreatePasskeyChallengeRequestObject) (openapi.CreatePasskeyChallengeResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	challenge, err := builtIn.ChallengePasskeys(ctx, optional(request.Params.UnderscoreUnderscoreHostNachoSignIn))
	if err != nil {
		return nil, signInError(err)
	}
	return openapi.CreatePasskeyChallenge200JSONResponse{
		ChallengeToken: challenge.Token,
		Options: openapi.PasskeyRequestOptions{
			Challenge: challenge.Options.Challenge.String(), RpId: challenge.Options.RelyingPartyID, Timeout: challenge.Options.Timeout,
			UserVerification: string(challenge.Options.UserVerification),
			AllowCredentials: passkeyDescriptors(challenge.Options.AllowedCredentials),
		},
	}, nil
}

func (s *Server) CreateSignInPasskey(ctx context.Context, request openapi.CreateSignInPasskeyRequestObject) (openapi.CreateSignInPasskeyResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	answer := auth.PasskeyAssertion{
		ID: request.Body.Credential.Id, ClientDataJSON: request.Body.Credential.ClientDataJSON,
		AuthenticatorData: request.Body.Credential.AuthenticatorData, Signature: request.Body.Credential.Signature,
	}
	if request.Body.Credential.UserHandle != nil {
		answer.UserHandle = *request.Body.Credential.UserHandle
	}
	result, err := builtIn.SignInWithPasskey(ctx, optional(request.Params.UnderscoreUnderscoreHostNachoSignIn), request.Body.ChallengeToken, answer)
	if err != nil {
		return nil, signInError(err)
	}
	s.finishSecondStep(ctx, builtIn, request.Params.UnderscoreUnderscoreHostNachoPending, result)
	return openapi.CreateSignInPasskey200JSONResponse{Next: openapi.SignInDone}, nil
}

// finishSecondStep sets the session of a sign-in whose second factor held, makes the account known in the browser, and
// removes the cookie that carried the sign-in there.
func (s *Server) finishSecondStep(ctx context.Context, builtIn *auth.BuiltIn, pending *string, result auth.SignInResult) {
	setCookie(ctx, hostCookie(secondStepCookie, "", -1))
	s.replaceSession(ctx, result.SessionToken)
	setCookie(ctx, auth.NewBrowserCookie(result.Browser))
	s.linkPending(ctx, builtIn, pending, result.SessionToken)
}

func (s *Server) CreatePasswordReset(ctx context.Context, request openapi.CreatePasswordResetRequestObject) (openapi.CreatePasswordResetResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	language, _ := ctx.Value(languageKey{}).(string)
	if err := builtIn.RequestReset(ctx, request.Body.Email, language); err != nil {
		return nil, signInError(err)
	}
	return openapi.CreatePasswordReset202Response{}, nil
}

func (s *Server) CreatePassword(ctx context.Context, request openapi.CreatePasswordRequestObject) (openapi.CreatePasswordResponseObject, error) {
	builtIn, err := s.passwordSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	result, err := builtIn.SetPassword(ctx, request.Body.Token, request.Body.Password)
	if err != nil {
		return nil, signInError(err)
	}
	setCookie(ctx, auth.NewBrowserCookie(result.Browser))
	if result.SessionToken == "" {
		return openapi.CreatePassword200JSONResponse{SignedIn: false}, nil
	}
	s.replaceSession(ctx, result.SessionToken)
	answer := openapi.CreatePassword200JSONResponse{SignedIn: true}
	if request.Params.UnderscoreUnderscoreHostNachoReturn != nil {
		if returnTo, ok := s.openReturn(*request.Params.UnderscoreUnderscoreHostNachoReturn); ok {
			answer.ReturnTo = &returnTo
		}
		setCookie(ctx, hostCookie(returnCookie, "", -1))
	}
	return answer, nil
}

func (s *Server) CreateEmailConfirmation(ctx context.Context, request openapi.CreateEmailConfirmationRequestObject) (openapi.CreateEmailConfirmationResponseObject, error) {
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	if err := builtIn.ConfirmEmailChange(ctx, request.Body.Token); err != nil {
		return nil, signInError(err)
	}
	return openapi.CreateEmailConfirmation204Response{}, nil
}

// linkVisitor is the browser that opened the link of a sign-in through a provider: the one the cookie names, and the
// account it is signed in to.
func linkVisitor(ctx context.Context, browser *string) (auth.LinkVisitor, error) {
	var visitor auth.LinkVisitor
	if browser != nil {
		visitor.Browser = *browser
	}
	session, ok := ctx.Value(browserSessionKey{}).(func() (auth.Identity, error))
	if !ok {
		return visitor, nil
	}
	identity, err := session()
	if errors.Is(err, auth.ErrNoSession) {
		return visitor, nil
	}
	if err != nil {
		return visitor, err
	}
	visitor.Account, visitor.Session = identity.AccountID, identity.SessionID
	return visitor, nil
}

func (s *Server) CreateIdentityLookup(ctx context.Context, request openapi.CreateIdentityLookupRequestObject) (openapi.CreateIdentityLookupResponseObject, error) {
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	visitor, err := linkVisitor(ctx, request.Params.UnderscoreUnderscoreHostNachoIdentity)
	if err != nil {
		return nil, err
	}
	link, err := builtIn.LookUpIdentity(ctx, request.Body.Token, visitor)
	if err != nil {
		return nil, signInError(err)
	}
	answer := openapi.CreateIdentityLookup200JSONResponse{
		Provider: link.Provider, Identity: link.Identity, Email: link.Email, Existing: link.Existing,
		BeganHere: link.Here, Next: openapi.IdentityLookupNext(link.Step), SignedIn: link.SignedIn,
		SignIn: openapi.IdentityLookupSignIn{Password: link.Password, Providers: append([]string{}, link.Providers...)},
	}
	if link.SignedInAs != "" {
		answer.SignedInAs = &link.SignedInAs
	}
	return answer, nil
}

func (s *Server) CreateIdentityRejection(ctx context.Context, request openapi.CreateIdentityRejectionRequestObject) (openapi.CreateIdentityRejectionResponseObject, error) {
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	pending := ""
	if request.Params.UnderscoreUnderscoreHostNachoPending != nil {
		pending = *request.Params.UnderscoreUnderscoreHostNachoPending
	}
	waits, err := builtIn.RejectIdentity(ctx, request.Body.Token, pending)
	if err != nil {
		return nil, signInError(err)
	}
	if waits {
		setCookie(ctx, hostCookie(auth.PendingIdentityCookie, "", -1))
	}
	return openapi.CreateIdentityRejection204Response{}, nil
}

func (s *Server) CreateIdentityConfirmation(ctx context.Context, request openapi.CreateIdentityConfirmationRequestObject) (openapi.CreateIdentityConfirmationResponseObject, error) {
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	visitor, err := linkVisitor(ctx, request.Params.UnderscoreUnderscoreHostNachoIdentity)
	if err != nil {
		return nil, err
	}
	confirmed, err := builtIn.ConfirmIdentity(ctx, request.Body.Token, visitor)
	if err != nil {
		return nil, signInError(err)
	}
	answer := openapi.CreateIdentityConfirmation200JSONResponse{Provider: confirmed.Provider, SignedIn: confirmed.SessionToken != ""}
	if confirmed.SessionToken != "" {
		s.replaceSession(ctx, confirmed.SessionToken)
		if request.Params.UnderscoreUnderscoreHostNachoReturn != nil {
			if returnTo, ok := s.openReturn(*request.Params.UnderscoreUnderscoreHostNachoReturn); ok {
				answer.ReturnTo = &returnTo
			}
			setCookie(ctx, hostCookie(returnCookie, "", -1))
		}
	}
	return answer, nil
}

// replaceSession sets the cookie of a new session and ends the one the browser held, so that signing in always makes
// a new session token (docs/specification.md 5.3).
func (s *Server) replaceSession(ctx context.Context, token string) {
	if previous, ok := ctx.Value(previousSessionKey{}).(func()); ok {
		previous()
	}
	setCookie(ctx, auth.NewSessionCookie(token))
}
