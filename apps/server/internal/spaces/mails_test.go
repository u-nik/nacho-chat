package spaces

import (
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

func TestInvitationMailNamesSpaceInviterLinkAndDeadline(t *testing.T) {
	data := invitationMailData{
		Space:     "Acme",
		Inviter:   "Ada",
		Link:      "https://nacho.example/invitations/token",
		ExpiresAt: time.Date(2027, time.March, 5, 23, 30, 0, 0, time.FixedZone("far", 14*3600)),
	}
	// The deadline is a day, written the way the language writes it, in UTC for everybody.
	for language, want := range map[string][]string{
		locale.German:  {"Einladung in den Space „Acme“", "Ada lädt dich", data.Link, "05.03.2027"},
		locale.English: {"Invitation to the space “Acme”", "Ada invites you", data.Link, "5 March 2027"},
		"fr":           {"Invitation to the space “Acme”"},
	} {
		message := invitationMail(language, "bob@example.com", data)
		if message.To != "bob@example.com" {
			t.Errorf("%s: to %q", language, message.To)
		}
		for _, part := range want {
			if !strings.Contains(message.Subject+"\n"+message.Body, part) {
				t.Errorf("%s: the e-mail lacks %q:\n%s\n%s", language, part, message.Subject, message.Body)
			}
		}
	}
	// A member without a name still invites somebody.
	data.Inviter = "  "
	if message := invitationMail(locale.German, "bob@example.com", data); !strings.Contains(message.Body, "Ein Mitglied lädt dich") {
		t.Errorf("e-mail of a nameless inviter:\n%s", message.Body)
	}
}

// Only an address that may register hears that the account is created along the way; where registration
// is off or limited to other domains, Keycloak would refuse.
func TestInvitationMailOffersAnAccountOnlyToAnAddressThatMayRegister(t *testing.T) {
	data := invitationMailData{Space: "Acme", Inviter: "Ada", Link: "https://nacho.example/invitations/token", ExpiresAt: time.Now()}
	for language, sentences := range map[string][2]string{
		locale.German:  {"und nur für diese E-Mail-Adresse.", "Hast du noch keinen Account, legst du ihn im selben Schritt an."},
		locale.English: {"and only for this e-mail address.", "If you do not have an account yet, you create one in the same step."},
	} {
		validity, account := sentences[0], sentences[1]
		for _, mayRegister := range []bool{true, false} {
			data.MayRegister = mayRegister
			body := invitationMail(language, "bob@example.com", data).Body
			if !strings.Contains(body, validity) {
				t.Errorf("%s, may register %t: the e-mail lacks how long the link is valid:\n%s", language, mayRegister, body)
			}
			if strings.Contains(body, account) != mayRegister {
				t.Errorf("%s, may register %t: the sentence about a new account is there: %t\n%s", language, mayRegister, !mayRegister, body)
			}
		}
	}
}

func TestOwnerNoticesExistInEveryLanguageForEveryNotice(t *testing.T) {
	purgeAt := time.Date(2027, time.March, 5, 12, 0, 0, 0, time.UTC)
	data := ownerNoticeData{Space: "Acme", Actor: "Ada", Subject: "Bob", Link: "https://nacho.example/s/acme", PurgeAt: &purgeAt}
	deadline := map[string]string{locale.German: "05.03.2027", locale.English: "5 March 2027"}
	for _, notice := range []string{NoticeOwnerAppointed, NoticeOwnerRevoked, NoticeSpaceDeleted, NoticeSpaceDeletedByOperator, NoticeSpaceRestored} {
		subjects := map[string]bool{}
		for _, language := range []string{locale.German, locale.English} {
			message, known := ownerNoticeMail(language, "owner@example.com", notice, data)
			if !known || message.To != "owner@example.com" || message.Subject == "" {
				t.Errorf("%s in %s: known %t, message %+v", notice, language, known, message)
				continue
			}
			parts := []string{"Acme", "Ada", data.Link}
			if notice == NoticeSpaceDeletedByOperator {
				// Who of the operator it was stays between them and the log of the installation.
				parts = []string{"Acme", map[string]string{locale.German: "Der Betreiber", locale.English: "The operator"}[language], data.Link}
				if strings.Contains(message.Body, "Ada") {
					t.Errorf("%s in %s names who did it:\n%s", notice, language, message.Body)
				}
			}
			for _, part := range parts {
				if !strings.Contains(message.Subject+"\n"+message.Body, part) {
					t.Errorf("%s in %s lacks %q:\n%s", notice, language, part, message.Body)
				}
			}
			if (notice == NoticeSpaceDeleted || notice == NoticeSpaceDeletedByOperator) && !strings.Contains(message.Body, deadline[language]) {
				t.Errorf("%s in %s does not say until when the space can be restored:\n%s", notice, language, message.Body)
			}
			// A subject is one line; anything else would be a header of its own.
			if strings.ContainsAny(message.Subject, "\r\n") {
				t.Errorf("%s in %s: subject with a line break %q", notice, language, message.Subject)
			}
			subjects[message.Subject] = true
		}
		if len(subjects) != 2 {
			t.Errorf("%s reads the same in German and English: %v", notice, subjects)
		}
	}

	days := int32(90)
	for notice, want := range map[string]map[string][]string{
		NoticeChannelRetention: {
			locale.German:  {"in den Channels des Space „Acme“ nach 90 Tagen gelöscht", "ab dem 05.03.2027", "in den Einstellungen des Space zurücknehmen"},
			locale.English: {"in the channels of the space “Acme” are deleted after 90 days", "from 5 March 2027", "back in the settings of the space"},
		},
		NoticeDirectRetention: {
			locale.German:  {"in den Direktnachrichten des Space „Acme“ nach 90 Tagen gelöscht", "ab dem 05.03.2027"},
			locale.English: {"in the direct messages of the space “Acme” are deleted after 90 days", "from 5 March 2027"},
		},
		NoticeRetentionOfChannel: {
			locale.German:  {"im Channel „#general“ des Space „Acme“ nach 90 Tagen gelöscht", "kann jeder Owner es zurücknehmen"},
			locale.English: {"in the channel “#general” of the space “Acme” are deleted after 90 days", "any owner can take it back."},
		},
	} {
		for language, parts := range want {
			shorter := data
			shorter.PurgeAt, shorter.Days, shorter.From, shorter.Channel = nil, &days, purgeAt, "general"
			message, known := ownerNoticeMail(language, "owner@example.com", notice, shorter)
			if !known || message.Subject == "" || strings.ContainsAny(message.Subject, "\r\n") {
				t.Errorf("%s in %s: known %t, subject %q", notice, language, known, message.Subject)
			}
			for _, part := range append(parts, "Ada", data.Link) {
				if !strings.Contains(message.Body, part) {
					t.Errorf("%s in %s lacks %q:\n%s", notice, language, part, message.Body)
				}
			}
		}
	}

	// A domain that has lapsed: nobody did it, so the notice names nobody and leads to the settings.
	lapsed := ownerNoticeData{Space: "Acme", Domain: "example.com", Link: "https://nacho.example/s/acme/settings"}
	for language, want := range map[string]string{
		locale.German:  "Seit 7 Tagen fehlt im DNS der Eintrag, der die Domain example.com für den Space „Acme“ nachweist.",
		locale.English: "For 7 days, the record in the DNS that proves the domain example.com for the space “Acme” has been missing.",
	} {
		message, known := ownerNoticeMail(language, "owner@example.com", NoticeDomainLapsed, lapsed)
		if !known || !strings.Contains(message.Subject, "example.com") || !strings.Contains(message.Subject, "Acme") {
			t.Errorf("lapsed domain in %s: known %t, subject %q", language, known, message.Subject)
		}
		for _, part := range []string{want, lapsed.Link} {
			if !strings.Contains(message.Body, part) {
				t.Errorf("lapsed domain in %s lacks %q:\n%s", language, part, message.Body)
			}
		}
	}

	// Stepping down names one person, not two.
	self := data
	self.Self, self.Subject = true, "Ada"
	for language, want := range map[string]string{
		locale.German:  "Ada hat die Owner-Rolle im Space „Acme“ abgegeben.",
		locale.English: "Ada gave up the owner role in the space “Acme”.",
	} {
		if message, _ := ownerNoticeMail(language, "owner@example.com", NoticeOwnerRevoked, self); !strings.Contains(message.Body, want) {
			t.Errorf("stepping down in %s:\n%s", language, message.Body)
		}
	}
	// Taking back the deletion does not open a space that is suspended, which both notices say.
	suspended := data
	suspended.Suspended = true
	for language, closed := range map[string]string{locale.German: "auch dann geschlossen", locale.English: "closed to its members even then"} {
		for _, notice := range []string{NoticeSpaceDeleted, NoticeSpaceDeletedByOperator} {
			for _, about := range []ownerNoticeData{data, suspended} {
				if message, _ := ownerNoticeMail(language, "owner@example.com", notice, about); strings.Contains(message.Body, closed) != about.Suspended {
					t.Errorf("%s in %s, suspended %t:\n%s", notice, language, about.Suspended, message.Body)
				}
			}
		}
	}
	for language, back := range map[string]string{locale.German: "wieder für alle Mitglieder da", locale.English: "there for all its members again"} {
		open, _ := ownerNoticeMail(language, "owner@example.com", NoticeSpaceRestored, data)
		closed, _ := ownerNoticeMail(language, "owner@example.com", NoticeSpaceRestored, suspended)
		if !strings.Contains(open.Body, back) || strings.Contains(closed.Body, back) {
			t.Errorf("restored in %s:\n%s\nand while it is suspended:\n%s", language, open.Body, closed.Body)
		}
	}
	// Names that are gone are written around, not left out.
	gone := ownerNoticeData{Space: "Acme", Link: data.Link}
	if message, _ := ownerNoticeMail(locale.German, "owner@example.com", NoticeOwnerAppointed, gone); !strings.Contains(message.Body, "Ein Owner hat ein Mitglied im Space „Acme“ zum Owner gemacht.") {
		t.Errorf("notice without names:\n%s", message.Body)
	}
	// A notice of a newer release is not sent as something else.
	if message, known := ownerNoticeMail(locale.English, "owner@example.com", "owner_something_new", data); known || message.Body != "" {
		t.Errorf("unknown notice: known %t, message %+v", known, message)
	}
}
