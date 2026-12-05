package spaces

import (
	"regexp"
	"strings"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

const (
	minSlugLength = 2
	maxSlugLength = 63
)

// A slug is a DNS label, so that a space can live under a subdomain later (docs/spezifikation.md 5.13).
var slugPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?$`)

// reservedSlugs are names a space must not take: they are host names of the platform today or likely ones
// tomorrow, or they would pass for the platform itself.
var reservedSlugs = map[string]bool{}

func init() {
	for _, name := range strings.Fields(`
		about abuse account accounts admin administrator api app apps assets auth autoconfig autodiscover
		billing blog cdn chat dashboard dev docs download downloads email files ftp health healthz help
		imap internal invitations invite legal localhost login logout mail metrics mx nacho news ns ns1
		ns2 pop pop3 postmaster privacy prod production register root s security settings signin signup
		smtp spaces staging static status support system terms test webmail ws www
	`) {
		reservedSlugs[name] = true
	}
}

func checkSlug(fields *validate.Fields, field, slug string) string {
	switch {
	case slug == "":
		fields.Add(field, apierror.FieldRequired)
	case len(slug) < minSlugLength:
		fields.Add(field, apierror.FieldTooShort)
	case len(slug) > maxSlugLength:
		fields.Add(field, apierror.FieldTooLong)
	// "--" at the third position marks an encoded international name (xn--…); none of those here.
	case !slugPattern.MatchString(slug) || (len(slug) >= 4 && slug[2:4] == "--"):
		fields.Add(field, apierror.FieldInvalid)
	case reservedSlugs[slug]:
		fields.Add(field, apierror.FieldReserved)
	}
	return slug
}
