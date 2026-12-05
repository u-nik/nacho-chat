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

func TestOwnerNoticesExistInEveryLanguageForEveryNotice(t *testing.T) {
	purgeAt := time.Date(2027, time.March, 5, 12, 0, 0, 0, time.UTC)
	data := ownerNoticeData{Space: "Acme", Actor: "Ada", Subject: "Bob", Link: "https://nacho.example/s/acme", PurgeAt: &purgeAt}
	deadline := map[string]string{locale.German: "05.03.2027", locale.English: "5 March 2027"}
	for _, notice := range []string{NoticeOwnerAppointed, NoticeOwnerRevoked, NoticeSpaceDeleted, NoticeSpaceRestored} {
		subjects := map[string]bool{}
		for _, language := range []string{locale.German, locale.English} {
			message, known := ownerNoticeMail(language, "owner@example.com", notice, data)
			if !known || message.To != "owner@example.com" || message.Subject == "" {
				t.Errorf("%s in %s: known %t, message %+v", notice, language, known, message)
				continue
			}
			for _, part := range []string{"Acme", "Ada", data.Link} {
				if !strings.Contains(message.Subject+"\n"+message.Body, part) {
					t.Errorf("%s in %s lacks %q:\n%s", notice, language, part, message.Body)
				}
			}
			if notice == NoticeSpaceDeleted && !strings.Contains(message.Body, deadline[language]) {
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
