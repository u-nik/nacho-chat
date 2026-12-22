package installation

import "testing"

func TestRegistrationAllows(t *testing.T) {
	domains := Registration{Mode: RegistrationDomains, Domains: []string{"example.com", "xn--bcher-kva.example"}}
	for _, tc := range []struct {
		name         string
		registration Registration
		email        string
		want         bool
	}{
		{"open", Registration{Mode: RegistrationOpen}, "ada@anywhere.example", true},
		{"zero value is open", Registration{}, "ada@anywhere.example", true},
		{"off", Registration{Mode: RegistrationOff}, "ada@example.com", false},
		{"listed domain", domains, "ada@example.com", true},
		{"listed domain in another case", domains, "Ada@Example.COM", true},
		{"punycode", domains, "ada@xn--bcher-kva.example", true},
		{"the last @ counts", domains, `"a@other.example"@example.com`, true},
		{"the last @ counts against", domains, `"a@example.com"@other.example`, false},
		{"other domain", domains, "ada@other.example", false},
		{"subdomain of a listed one", domains, "ada@mail.example.com", false},
		{"listed one as suffix only", domains, "ada@notexample.com", false},
		{"no @", domains, "example.com", false},
	} {
		if got := tc.registration.Allows(tc.email); got != tc.want {
			t.Errorf("%s: Allows(%q) = %t, want %t", tc.name, tc.email, got, tc.want)
		}
	}
}

func TestRegistrationOffered(t *testing.T) {
	for mode, want := range map[RegistrationMode]bool{
		RegistrationOpen: true, RegistrationDomains: true, RegistrationOff: false, "": true,
	} {
		if got := (Registration{Mode: mode}).Offered(); got != want {
			t.Errorf("%q: Offered() = %t, want %t", mode, got, want)
		}
	}
}

func TestSpaceCreationAllows(t *testing.T) {
	for _, tc := range []struct {
		setting       SpaceCreation
		platformAdmin bool
		want          bool
	}{
		{SpaceCreationEveryone, false, true},
		{SpaceCreationEveryone, true, true},
		{"", false, true},
		{SpaceCreationPlatformAdmins, false, false},
		{SpaceCreationPlatformAdmins, true, true},
	} {
		if got := tc.setting.Allows(tc.platformAdmin); got != tc.want {
			t.Errorf("%q, platform admin %t: Allows = %t, want %t", tc.setting, tc.platformAdmin, got, tc.want)
		}
	}
}

func TestPlatformAdminsIncludes(t *testing.T) {
	admins := PlatformAdmins{"ada@example.com", "jörg@example.org"}
	for email, want := range map[string]bool{
		"ada@example.com":  true,
		"Ada@Example.COM":  true,
		"JÖRG@example.org": true,
		"bob@example.com":  false,
		"":                 false,
		"ada@example.co":   false,
	} {
		if got := admins.Includes(email); got != want {
			t.Errorf("Includes(%q) = %t, want %t", email, got, want)
		}
	}
	if (PlatformAdmins{}).Includes("ada@example.com") {
		t.Error("an empty list names nobody")
	}
}
