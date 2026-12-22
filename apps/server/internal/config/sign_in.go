package config

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// SignIn is how the built-in sign-in lets people in (docs/specification.md 5.3): with a password of Nacho's own,
// through identity providers over OpenID Connect, or both.
type SignIn struct {
	// Password: people sign in with an address and a password of Nacho's own. Without it, only providers sign in.
	Password  bool
	Providers []SignInProvider
}

// SignInProvider is an identity provider of the built-in sign-in, from the chart's values (signIn.providers and the
// presets google and microsoft).
type SignInProvider struct {
	// ID is part of the callback address (/auth/callback/<id>) and is stored with every linked account.
	ID string
	// Name is the text of the button.
	Name string
	// Kind is oidc, or google or microsoft for the presets: Microsoft's issuer needs a check of its own.
	Kind         string
	Issuer       string
	ClientID     string
	ClientSecret string
	// EmailTrusted: an address the provider reports as confirmed counts as confirmed. Never for Microsoft
	// (decision 24).
	EmailTrusted bool
	// Accounts is all or registration: whether the provider creates an account for every new address or only for
	// one that the installation's registration allows.
	Accounts string
	// FollowSession: the session keeps the provider's refresh token, renews it, follows the address and ends with
	// the provider's session.
	FollowSession bool
}

// The kinds of providers.
const (
	ProviderOIDC      = "oidc"
	ProviderGoogle    = "google"
	ProviderMicrosoft = "microsoft"
)

// Who a provider creates accounts for.
const (
	ProviderAccountsAll          = "all"
	ProviderAccountsRegistration = "registration"
)

const (
	maxSignInProviders  = 20
	providerNameLength  = 64
	providerClientIDMax = 255
	googleIssuer        = "https://accounts.google.com"
)

var (
	providerID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	// A tenant's ID (a GUID) or an alias: a domain name as tenant would turn away every token, whose tid is a GUID.
	microsoftIssuer = regexp.MustCompile(`^https://login\.microsoftonline\.com/(common|organizations|consumers|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/v2\.0$`)
)

// ProviderSecretVariable is the variable that carries a provider's client secret, from the Secret
// secrets.identityProviders.
func ProviderSecretVariable(id string) string {
	return "NACHO_SIGN_IN_PROVIDER_SECRET_" + strings.ToUpper(strings.ReplaceAll(id, "-", "_"))
}

// signIn reads how the built-in sign-in lets people in. Where Keycloak signs people in (builtIn false), it
// configures its providers itself, and neither variable may be set.
func (r *reader) signIn(builtIn bool) SignIn {
	const (
		passwordName  = "NACHO_SIGN_IN_PASSWORD"
		providersName = "NACHO_SIGN_IN_PROVIDERS"
	)
	if !builtIn {
		for _, name := range []string{passwordName, providersName} {
			if r.optional(name, "") != "" {
				r.fail(name, "set only where the installation signs people in itself (without NACHO_OIDC_ISSUER_URL)")
			}
		}
		return SignIn{Password: true}
	}
	signIn := SignIn{Password: r.switchOn(passwordName)}
	raw := r.optional(providersName, "")
	if raw == "" {
		if !signIn.Password {
			r.fail(passwordName, "false needs at least one provider in "+providersName)
		}
		return signIn
	}
	var listed []struct {
		ID            string `json:"id"`
		Name          string `json:"name"`
		Kind          string `json:"kind"`
		Issuer        string `json:"issuer"`
		ClientID      string `json:"clientId"`
		EmailTrusted  bool   `json:"emailTrusted"`
		Accounts      string `json:"accounts"`
		FollowSession bool   `json:"followSession"`
	}
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&listed); err != nil {
		r.fail(providersName, "expected a JSON list of providers")
		return signIn
	}
	if len(listed) > maxSignInProviders {
		r.fail(providersName, "at most 20 providers")
		return signIn
	}
	seen := map[string]bool{}
	for _, entry := range listed {
		provider := SignInProvider{
			ID: entry.ID, Name: entry.Name, Kind: entry.Kind, Issuer: entry.Issuer, ClientID: entry.ClientID,
			EmailTrusted: entry.EmailTrusted, Accounts: entry.Accounts, FollowSession: entry.FollowSession,
		}
		if problem := checkProvider(&provider); problem != "" {
			r.fail(providersName, "provider "+quoted(entry.ID)+": "+problem)
			continue
		}
		if seen[provider.ID] {
			r.fail(providersName, "provider "+quoted(provider.ID)+" twice")
			continue
		}
		seen[provider.ID] = true
		provider.ClientSecret = r.required(ProviderSecretVariable(provider.ID))
		signIn.Providers = append(signIn.Providers, provider)
	}
	if !signIn.Password && len(signIn.Providers) == 0 {
		r.fail(passwordName, "false needs at least one provider in "+providersName)
	}
	return signIn
}

// checkProvider fills in the defaults of a provider and its preset, and says what is wrong with it.
func checkProvider(provider *SignInProvider) string {
	if !providerID.MatchString(provider.ID) {
		return "id: lowercase letters, digits and hyphens, starting with a letter, at most 32"
	}
	if provider.ID == "nacho" {
		// Sessions of Nacho's own name their sign-in nacho:<uuid>, a provider's <id>:<sid>.
		return "id: nacho is reserved"
	}
	if provider.Kind == "" {
		provider.Kind = ProviderOIDC
	}
	if provider.Accounts == "" {
		provider.Accounts = ProviderAccountsAll
	}
	switch provider.Kind {
	case ProviderOIDC:
	case ProviderGoogle:
		if provider.Issuer == "" {
			provider.Issuer = googleIssuer
		}
		if provider.Issuer != googleIssuer {
			return "issuer: Google's is " + googleIssuer
		}
	case ProviderMicrosoft:
		if !microsoftIssuer.MatchString(provider.Issuer) {
			return "issuer: https://login.microsoftonline.com/<tenant>/v2.0"
		}
		if provider.EmailTrusted {
			return "emailTrusted: Microsoft's addresses are never trusted"
		}
	default:
		return "kind: oidc, google or microsoft"
	}
	if provider.Accounts != ProviderAccountsAll && provider.Accounts != ProviderAccountsRegistration {
		return "accounts: all or registration"
	}
	issuer, err := url.Parse(provider.Issuer)
	if err != nil || issuer.Scheme != "https" || issuer.Host == "" || issuer.RawQuery != "" || issuer.Fragment != "" {
		return "issuer: an https address without query or fragment"
	}
	breaks := func(c rune) bool { return unicode.IsControl(c) || unicode.In(c, unicode.Zl, unicode.Zp) }
	if provider.Name == "" || !utf8.ValidString(provider.Name) || provider.Name != strings.TrimSpace(provider.Name) ||
		strings.ContainsFunc(provider.Name, breaks) || utf8.RuneCountInString(provider.Name) > providerNameLength {
		return "name: one line of at most 64 characters"
	}
	if provider.ClientID == "" || len(provider.ClientID) > providerClientIDMax {
		return "clientId: required, at most 255 characters"
	}
	return ""
}

func quoted(value string) string {
	return `"` + value + `"`
}
