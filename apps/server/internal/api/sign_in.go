package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The operations of the built-in sign-in (docs/specification.md 5.3), under /auth/ so that the limit per IP address at
// the Ingress covers them. They need no session and set cookies, which the guard writes once the operation has
// answered (setCookie). Where Keycloak or another provider signs people in, they do not exist: not_found.

// SignInPaths are the routes of the operations of the tag sign-in; Register mounts them next to /api/.
var SignInPaths = []string{
	"GET /auth/captcha",
	"POST /auth/registrations",
	"POST /auth/sign-ins",
	"POST /auth/sign-in-codes",
	"POST /auth/password-resets",
	"POST /auth/passwords",
	"POST /auth/email-confirmations",
}

const (
	secondStepCookie = "__Host-nacho-sign-in"
	returnCookie     = "__Host-nacho-return"
	purposeReturn    = "registration-return"
	returnLifetime   = time.Hour
	// The desktop app holds a return address to the same limit (auth.maxReturnToBytes).
	maxReturnToBytes = 2000
)

type cookieJarKey struct{}

// cookieJar collects the cookies an operation sets; the guard writes them to the answer.
type cookieJar struct{ cookies []*http.Cookie }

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

// returnState is what the cookie __Host-nacho-return carries, sealed: the page that wanted a registration.
type returnState struct {
	ReturnTo string `json:"r"`
	Expires  int64  `json:"e"`
}

func (s *Server) sealReturn(returnTo string) string {
	payload, err := json.Marshal(returnState{ReturnTo: returnTo, Expires: time.Now().Add(returnLifetime).Unix()})
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(s.box.Seal(purposeReturn, payload))
}

func (s *Server) openReturn(value string) (string, bool) {
	sealed, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return "", false
	}
	payload, err := s.box.Open(purposeReturn, sealed)
	if err != nil {
		return "", false
	}
	var state returnState
	if err := json.Unmarshal(payload, &state); err != nil || time.Now().Unix() >= state.Expires {
		return "", false
	}
	returnTo := urls.LocalPath(state.ReturnTo, "")
	return returnTo, returnTo != ""
}

func (s *Server) builtInSignIn() (*auth.BuiltIn, error) {
	if s.builtIn == nil {
		return nil, apierror.NotFound()
	}
	return s.builtIn, nil
}

func (s *Server) GetCaptchaChallenge(_ context.Context, _ openapi.GetCaptchaChallengeRequestObject) (openapi.GetCaptchaChallengeResponseObject, error) {
	builtIn, err := s.builtInSignIn()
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
	builtIn, err := s.builtInSignIn()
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
	builtIn, err := s.builtInSignIn()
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
		return openapi.CreateSignIn200JSONResponse{Next: openapi.SignInCode}, nil
	}
	s.replaceSession(ctx, result.SessionToken)
	return openapi.CreateSignIn200JSONResponse{Next: openapi.SignInDone}, nil
}

func (s *Server) CreateSignInCode(ctx context.Context, request openapi.CreateSignInCodeRequestObject) (openapi.CreateSignInCodeResponseObject, error) {
	builtIn, err := s.builtInSignIn()
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	sealed := ""
	if request.Params.UnderscoreUnderscoreHostNachoSignIn != nil {
		sealed = *request.Params.UnderscoreUnderscoreHostNachoSignIn
	}
	token, err := builtIn.SecondStep(ctx, sealed, request.Body.Code)
	if err != nil {
		return nil, signInError(err)
	}
	setCookie(ctx, hostCookie(secondStepCookie, "", -1))
	s.replaceSession(ctx, token)
	return openapi.CreateSignInCode200JSONResponse{Next: openapi.SignInDone}, nil
}

func (s *Server) CreatePasswordReset(ctx context.Context, request openapi.CreatePasswordResetRequestObject) (openapi.CreatePasswordResetResponseObject, error) {
	builtIn, err := s.builtInSignIn()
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
	builtIn, err := s.builtInSignIn()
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

// replaceSession sets the cookie of a new session and ends the one the browser held, so that signing in always makes
// a new session token (docs/specification.md 5.3).
func (s *Server) replaceSession(ctx context.Context, token string) {
	if previous, ok := ctx.Value(previousSessionKey{}).(func()); ok {
		previous()
	}
	setCookie(ctx, auth.NewSessionCookie(token))
}
