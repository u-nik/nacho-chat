package spaces

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
)

// The texts of the e-mails this package sends, German in the informal form the product uses throughout.

// date writes a day the way the language does. Deadlines are days away; the hour would only add a time zone
// to explain.
func date(language string, t time.Time) string {
	if language == locale.German {
		return t.UTC().Format("02.01.2006")
	}
	return t.UTC().Format("2 January 2006")
}

func or(name, fallback string) string {
	if strings.TrimSpace(name) == "" {
		return fallback
	}
	return name
}

type invitationMailData struct {
	Space     string
	Inviter   string
	Link      string
	ExpiresAt time.Time
	// MayRegister says whether the invited address may register on this installation: only then does the
	// e-mail say that an account is created along the way.
	MayRegister bool
}

func invitationMail(language, to string, data invitationMailData) mail.Message {
	if language == locale.German {
		validity := fmt.Sprintf("Der Link gilt bis zum %s und nur für diese E-Mail-Adresse.", date(language, data.ExpiresAt))
		if data.MayRegister {
			validity += " Hast du noch keinen Account, legst du ihn im selben Schritt an."
		}
		return mail.Letter{
			Language: locale.German,
			Subject:  fmt.Sprintf("Einladung in den Space „%s“", data.Space),
			Greeting: "Hallo,",
			Paragraphs: []string{
				fmt.Sprintf("%s lädt dich in den Space „%s“ bei Nacho ein.", or(data.Inviter, "Ein Mitglied"), data.Space),
			},
			Action: &mail.Action{Label: "Einladung annehmen", URL: data.Link},
			Notes: []string{
				validity,
				"Wenn du diese Einladung nicht erwartet hast, kannst du die E-Mail ignorieren.",
			},
		}.Message(to)
	}
	validity := fmt.Sprintf("The link is valid until %s and only for this e-mail address.", date(language, data.ExpiresAt))
	if data.MayRegister {
		validity += " If you do not have an account yet, you create one in the same step."
	}
	return mail.Letter{
		Language: locale.English,
		Subject:  fmt.Sprintf("Invitation to the space “%s”", data.Space),
		Greeting: "Hello,",
		Paragraphs: []string{
			fmt.Sprintf("%s invites you to the space “%s” on Nacho.", or(data.Inviter, "A member"), data.Space),
		},
		Action: &mail.Action{Label: "Accept the invitation", URL: data.Link},
		Notes: []string{
			validity,
			"If you did not expect this invitation, you can ignore this e-mail.",
		},
	}.Message(to)
}

type ownerNoticeData struct {
	Space string
	// Actor made the change, Subject is who it is about. Either is empty when the name is not known any more.
	Actor   string
	Subject string
	// Self reports that the actor changed their own role.
	Self bool
	Link string
	// PurgeAt is set while the space is deleted.
	PurgeAt *time.Time
	// Domain is the domain a notice is about.
	Domain string
	// Days is the period that waits, nil for forever, and From when it applies; Channel is the channel it is for.
	// SpaceDays says instead that the channel follows the space from then on.
	Days      *int32
	From      time.Time
	Channel   string
	SpaceDays bool
}

// retentionText says what becomes of the messages where, as a sentence about a period that waits.
func retentionText(german bool, notice string, data ownerNoticeData) string {
	where := "in the channels of the space “" + data.Space + "”"
	switch {
	case german && notice == NoticeChannelRetention:
		where = "in den Channels des Space „" + data.Space + "“"
	case german && notice == NoticeDirectRetention:
		where = "in den Direktnachrichten des Space „" + data.Space + "“"
	case german:
		where = "im Channel „#" + data.Channel + "“ des Space „" + data.Space + "“"
	case notice == NoticeDirectRetention:
		where = "in the direct messages of the space “" + data.Space + "”"
	case notice == NoticeRetentionOfChannel:
		where = "in the channel “#" + data.Channel + "” of the space “" + data.Space + "”"
	}
	period, day := "", ""
	if data.Days != nil {
		period = strconv.Itoa(int(*data.Days))
		day = " days"
		if *data.Days == 1 {
			day = " day"
		}
	}
	switch {
	case german && data.SpaceDays:
		return fmt.Sprintf("%s hat festgelegt, dass für Nachrichten %s wieder die Frist des Space gilt.", or(data.Actor, "Ein Owner"), where)
	case german:
		unit := " Tagen"
		if period == "1" {
			unit = " Tag"
		}
		return fmt.Sprintf("%s hat festgelegt, dass Nachrichten %s nach %s gelöscht werden.", or(data.Actor, "Ein Owner"), where, period+unit)
	case data.SpaceDays:
		return fmt.Sprintf("%s decided that the period of the space applies again to messages %s.", or(data.Actor, "An owner"), where)
	default:
		return fmt.Sprintf("%s decided that messages %s are deleted after %s.", or(data.Actor, "An owner"), where, period+day)
	}
}

// ownerNoticeMail returns the message for a notice; known is false for a notice this release does not have.
func ownerNoticeMail(language, to, notice string, data ownerNoticeData) (message mail.Message, known bool) {
	german := language == locale.German
	var subject, text string
	switch notice {
	case NoticeOwnerAppointed:
		if german {
			subject = fmt.Sprintf("Neuer Owner im Space „%s“", data.Space)
			text = fmt.Sprintf("%s hat %s im Space „%s“ zum Owner gemacht.",
				or(data.Actor, "Ein Owner"), or(data.Subject, "ein Mitglied"), data.Space)
		} else {
			subject = fmt.Sprintf("New owner in the space “%s”", data.Space)
			text = fmt.Sprintf("%s made %s an owner of the space “%s”.",
				or(data.Actor, "An owner"), or(data.Subject, "a member"), data.Space)
		}
	case NoticeOwnerRevoked:
		switch {
		case german && data.Self:
			subject = fmt.Sprintf("Ein Owner weniger im Space „%s“", data.Space)
			text = fmt.Sprintf("%s hat die Owner-Rolle im Space „%s“ abgegeben.", or(data.Actor, "Ein Owner"), data.Space)
		case german:
			subject = fmt.Sprintf("Ein Owner weniger im Space „%s“", data.Space)
			text = fmt.Sprintf("%s hat %s im Space „%s“ die Owner-Rolle entzogen.",
				or(data.Actor, "Ein Owner"), or(data.Subject, "einem Mitglied"), data.Space)
		case data.Self:
			subject = fmt.Sprintf("One owner fewer in the space “%s”", data.Space)
			text = fmt.Sprintf("%s gave up the owner role in the space “%s”.", or(data.Actor, "An owner"), data.Space)
		default:
			subject = fmt.Sprintf("One owner fewer in the space “%s”", data.Space)
			text = fmt.Sprintf("%s took the owner role in the space “%s” away from %s.",
				or(data.Actor, "An owner"), data.Space, or(data.Subject, "a member"))
		}
	case NoticeOwnerDeactivated:
		if german {
			subject = fmt.Sprintf("Ein Owner im Space „%s“ ist deaktiviert", data.Space)
			text = fmt.Sprintf("%s hat %s im Space „%s“ deaktiviert. Die Owner-Rolle bleibt bestehen und gilt wieder, sobald jemand die Deaktivierung aufhebt.",
				or(data.Actor, "Ein Owner"), or(data.Subject, "einen Owner"), data.Space)
		} else {
			subject = fmt.Sprintf("An owner of the space “%s” has been deactivated", data.Space)
			text = fmt.Sprintf("%s deactivated %s in the space “%s”. The owner role stays and applies again as soon as somebody lifts the deactivation.",
				or(data.Actor, "An owner"), or(data.Subject, "an owner"), data.Space)
		}
	case NoticeOwnerReactivated:
		if german {
			subject = fmt.Sprintf("Ein Owner im Space „%s“ ist wieder aktiv", data.Space)
			text = fmt.Sprintf("%s hat die Deaktivierung von %s im Space „%s“ aufgehoben. Die Owner-Rolle gilt wieder.",
				or(data.Actor, "Ein Owner"), or(data.Subject, "einem Owner"), data.Space)
		} else {
			subject = fmt.Sprintf("An owner of the space “%s” is active again", data.Space)
			text = fmt.Sprintf("%s lifted the deactivation of %s in the space “%s”. The owner role applies again.",
				or(data.Actor, "An owner"), or(data.Subject, "an owner"), data.Space)
		}
	case NoticeSpaceDeleted:
		// The worker sends this only while the space is deleted, so the deadline is known.
		deadline := ""
		if data.PurgeAt != nil {
			deadline = date(language, *data.PurgeAt)
		}
		if german {
			subject = fmt.Sprintf("Der Space „%s“ wurde gelöscht", data.Space)
			text = fmt.Sprintf("%s hat den Space „%s“ gelöscht.\n\nBis zum %s kann jeder Owner die Löschung zurücknehmen. Danach wird der Space mit allen Inhalten endgültig entfernt.",
				or(data.Actor, "Ein Owner"), data.Space, deadline)
		} else {
			subject = fmt.Sprintf("The space “%s” was deleted", data.Space)
			text = fmt.Sprintf("%s deleted the space “%s”.\n\nUntil %s any owner can take the deletion back. After that the space and everything in it is removed for good.",
				or(data.Actor, "An owner"), data.Space, deadline)
		}
	case NoticeSpaceRestored:
		if german {
			subject = fmt.Sprintf("Der Space „%s“ ist wiederhergestellt", data.Space)
			text = fmt.Sprintf("%s hat die Löschung des Space „%s“ zurückgenommen. Der Space ist wieder für alle Mitglieder da.",
				or(data.Actor, "Ein Owner"), data.Space)
		} else {
			subject = fmt.Sprintf("The space “%s” has been restored", data.Space)
			text = fmt.Sprintf("%s took the deletion of the space “%s” back. The space is there for all its members again.",
				or(data.Actor, "An owner"), data.Space)
		}
	case NoticeChannelRetention, NoticeDirectRetention, NoticeRetentionOfChannel:
		// The worker sends this only while the period waits, so there is a day before which it can be taken back. A channel
		// has it in its own settings or, for an owner who does not belong to it, in those of the space.
		place := " in the settings of the space"
		if german {
			place = " in den Einstellungen des Space"
		}
		if notice == NoticeRetentionOfChannel {
			place = ""
		}
		if german {
			subject = fmt.Sprintf("Nachrichten im Space „%s“ werden künftig gelöscht", data.Space)
			text = fmt.Sprintf("%s\n\nDas gilt ab dem %s. Bis dahin kann jeder Owner es%s zurücknehmen. Danach werden ältere Nachrichten mit ihren Dateien endgültig gelöscht, und niemand kann sie zurückholen.",
				retentionText(true, notice, data), date(language, data.From), place)
		} else {
			subject = fmt.Sprintf("Messages in the space “%s” will be deleted", data.Space)
			text = fmt.Sprintf("%s\n\nThis applies from %s. Until then any owner can take it back%s. After that older messages are deleted for good with their files, and nobody can bring them back.",
				retentionText(false, notice, data), date(language, data.From), place)
		}
	case NoticeDomainLapsed:
		if german {
			subject = fmt.Sprintf("%s öffnet den Space „%s“ nicht mehr", data.Domain, data.Space)
			text = fmt.Sprintf("Seit %d Tagen fehlt im DNS der Eintrag, der die Domain %s für den Space „%s“ nachweist. Wer eine Adresse unter dieser Domain hat, kann dem Space deshalb nicht mehr ohne Einladung beitreten. Wer schon Mitglied ist, bleibt es.\n\nSteht der Eintrag wieder im DNS, weist ein Owner die Domain in den Einstellungen des Space erneut nach.",
				DomainGraceDays, data.Domain, data.Space)
		} else {
			subject = fmt.Sprintf("%s no longer opens the space “%s”", data.Domain, data.Space)
			text = fmt.Sprintf("For %d days, the record in the DNS that proves the domain %s for the space “%s” has been missing. People with an address under this domain can therefore no longer join the space without an invitation. Whoever is a member already stays one.\n\nOnce the record is back in the DNS, an owner proves the domain again in the settings of the space.",
				DomainGraceDays, data.Domain, data.Space)
		}
	default:
		return mail.Message{}, false
	}

	// A notice of several paragraphs separates them by an empty line.
	paragraphs := strings.Split(text, "\n\n")
	letter := mail.Letter{
		Language:   locale.English,
		Subject:    subject,
		Greeting:   "Hello,",
		Paragraphs: paragraphs,
		Action:     &mail.Action{Label: "To the space", URL: data.Link},
		Notes: []string{
			"You get this message because you are an owner of this space or were one until just now. Changes to the owners, shorter periods for keeping messages and the deletion of a space always go to all owners.",
		},
	}
	if german {
		letter.Language, letter.Greeting, letter.Action.Label = locale.German, "Hallo,", "Zum Space"
		letter.Notes = []string{
			"Du bekommst diese Nachricht, weil du Owner dieses Space bist oder es bis eben warst. Änderungen an den Ownern, kürzere Aufbewahrungsfristen und die Löschung eines Space gehen immer an alle Owner.",
		}
	}
	if notice == NoticeDomainLapsed {
		// Nobody has done anything here, and it goes to the owners of this moment only.
		letter.Action.Label, letter.Notes = "To the settings", []string{"You get this message because you are an owner of this space."}
		if german {
			letter.Action.Label, letter.Notes = "Zu den Einstellungen", []string{"Du bekommst diese Nachricht, weil du Owner dieses Space bist."}
		}
	}
	return letter.Message(to), true
}
