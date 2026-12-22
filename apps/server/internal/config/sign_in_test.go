package config

import (
	"strings"
	"testing"
)

// builtInEnv is the API's environment without Keycloak, with the given sign-in variables.
func builtInEnv(t *testing.T, overrides map[string]string) {
	t.Helper()
	env := map[string]string{
		"NACHO_OIDC_ISSUER_URL": "", "NACHO_OIDC_CLIENT_ID": "", "NACHO_OIDC_CLIENT_SECRET": "",
		"NACHO_CAPTCHA_KEY": "", "NACHO_CAPTCHA_COMPLEXITY": "", "NACHO_CAPTCHA_EXPIRE_SECONDS": "",
		"NACHO_SIGN_IN_PASSWORD": "", "NACHO_SIGN_IN_PROVIDERS": "",
	}
	for name, value := range overrides {
		env[name] = value
	}
	setAPIEnv(t, env)
}

// The providers of the built-in sign-in come as a JSON list, the presets filled in, each with its secret.
func TestSignInProviders(t *testing.T) {
	builtInEnv(t, map[string]string{
		"NACHO_SIGN_IN_PROVIDERS": `[{"id":"google","name":"Google","kind":"google","clientId":"g","emailTrusted":true},` +
			`{"id":"microsoft","name":"Microsoft","kind":"microsoft","issuer":"https://login.microsoftonline.com/common/v2.0","clientId":"m"},` +
			`{"id":"company-sso","name":"Company login","issuer":"https://sso.example.com/realms/acme","clientId":"nacho","emailTrusted":true,"accounts":"registration","followSession":true}]`,
		"NACHO_SIGN_IN_PROVIDER_SECRET_GOOGLE":      "google-secret",
		"NACHO_SIGN_IN_PROVIDER_SECRET_MICROSOFT":   "microsoft-secret",
		"NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY_SSO": "company-secret",
	})
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.SignIn.Password || len(cfg.SignIn.Providers) != 3 {
		t.Fatalf("SignIn: %+v", cfg.SignIn)
	}
	google, microsoft, company := cfg.SignIn.Providers[0], cfg.SignIn.Providers[1], cfg.SignIn.Providers[2]
	if google.Issuer != "https://accounts.google.com" || google.ClientSecret != "google-secret" || google.Accounts != ProviderAccountsAll {
		t.Errorf("google: %+v", google)
	}
	if microsoft.Kind != ProviderMicrosoft || microsoft.EmailTrusted || microsoft.ClientSecret != "microsoft-secret" {
		t.Errorf("microsoft: %+v", microsoft)
	}
	if company.Kind != ProviderOIDC || !company.FollowSession || company.Accounts != ProviderAccountsRegistration || company.ClientSecret != "company-secret" {
		t.Errorf("company: %+v", company)
	}
}

// Whatever a provider gets wrong is named; the password may be off only with a provider.
func TestSignInProvidersRefuse(t *testing.T) {
	valid := `{"id":"company","name":"Company","issuer":"https://sso.example.com/realms/acme","clientId":"nacho"}`
	for name, tc := range map[string]struct {
		providers, password, secret, want string
	}{
		"no JSON":             {providers: "company", want: "JSON list"},
		"unknown field":       {providers: `[{"id":"company","name":"C","issuer":"https://x.example","clientId":"c","color":"red"}]`, want: "JSON list"},
		"bad id":              {providers: `[{"id":"Company","name":"C","issuer":"https://x.example","clientId":"c"}]`, want: "id:"},
		"reserved id":         {providers: `[{"id":"nacho","name":"C","issuer":"https://x.example","clientId":"c"}]`, want: "reserved"},
		"twice":               {providers: "[" + valid + "," + valid + "]", want: "twice"},
		"http issuer":         {providers: `[{"id":"company","name":"C","issuer":"http://x.example","clientId":"c"}]`, want: "issuer"},
		"no name":             {providers: `[{"id":"company","name":"","issuer":"https://x.example","clientId":"c"}]`, want: "name"},
		"no client":           {providers: `[{"id":"company","name":"C","issuer":"https://x.example","clientId":""}]`, want: "clientId"},
		"accounts":            {providers: `[{"id":"company","name":"C","issuer":"https://x.example","clientId":"c","accounts":"some"}]`, want: "accounts"},
		"trusted microsoft":   {providers: `[{"id":"ms","name":"M","kind":"microsoft","issuer":"https://login.microsoftonline.com/common/v2.0","clientId":"c","emailTrusted":true}]`, want: "never trusted"},
		"microsoft issuer":    {providers: `[{"id":"ms","name":"M","kind":"microsoft","issuer":"https://sso.example.com","clientId":"c"}]`, want: "login.microsoftonline.com"},
		"google issuer":       {providers: `[{"id":"g","name":"G","kind":"google","issuer":"https://sso.example.com","clientId":"c"}]`, want: "Google's"},
		"no secret":           {providers: "[" + valid + "]", secret: "-", want: "NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY"},
		"password off alone":  {password: "false", want: "at least one provider"},
		"password not a bool": {password: "maybe", want: "true or false"},
	} {
		t.Run(name, func(t *testing.T) {
			env := map[string]string{"NACHO_SIGN_IN_PROVIDERS": tc.providers, "NACHO_SIGN_IN_PASSWORD": tc.password, "NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY": "s"}
			if tc.secret == "-" {
				env["NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY"] = ""
			}
			builtInEnv(t, env)
			_, err := LoadAPI()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error %v, want one naming %q", err, tc.want)
			}
		})
	}
}

// With Keycloak, it brings its own providers: neither variable may be set.
func TestSignInProvidersNeedTheBuiltInSignIn(t *testing.T) {
	setAPIEnv(t, map[string]string{"NACHO_SIGN_IN_PASSWORD": "false", "NACHO_SIGN_IN_PROVIDERS": ""})
	if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_SIGN_IN_PASSWORD") {
		t.Errorf("error %v", err)
	}
}
