package spaces

import (
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
)

// The e-mails this package sends; what they say is in internal/locale.

// hasName reports whether there is a name to say. Without one, a text names somebody by what they are in the space.
func hasName(name string) bool { return strings.TrimSpace(name) != "" }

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
	texts := locale.In(language)
	valid := texts.Say("spaces.invitation.valid", "date", texts.Day(data.ExpiresAt))
	if data.MayRegister {
		valid = texts.Say("spaces.invitation.validToRegister", "date", texts.Day(data.ExpiresAt))
	}
	return mail.Letter{
		Language:   texts.Language(),
		Subject:    texts.Say("spaces.invitation.subject", "space", data.Space),
		Greeting:   texts.Say("letters.greeting"),
		Paragraphs: []string{texts.Say("spaces.invitation.text", "hasInviter", hasName(data.Inviter), "inviter", data.Inviter, "space", data.Space)},
		Action:     &mail.Action{Label: texts.Say("spaces.invitation.action"), URL: data.Link},
		Notes:      []string{valid, texts.Say("spaces.invitation.ignore")},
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
	// Suspended reports that a platform admin has suspended the space.
	Suspended bool
	// Domain is the domain a notice is about.
	Domain string
	// Days is the period that waits, nil for forever, and From when it applies; Channel is the channel it is for.
	// SpaceDays says instead that the channel follows the space from then on.
	Days      *int32
	From      time.Time
	Channel   string
	SpaceDays bool
}

// retentionText says what becomes of the messages, as a sentence about a period that waits.
func retentionText(texts locale.Texts, notice string, data ownerNoticeData) string {
	named := hasName(data.Actor)
	if data.SpaceDays {
		return texts.Say("spaces.notices.retention.channelAsSpace", "hasActor", named, "actor", data.Actor, "channel", data.Channel, "space", data.Space)
	}
	days := int32(0)
	if data.Days != nil {
		days = *data.Days
	}
	switch notice {
	case NoticeDirectRetention:
		return texts.Say("spaces.notices.retention.directMessages", "hasActor", named, "actor", data.Actor, "space", data.Space, "days", days)
	case NoticeRetentionOfChannel:
		return texts.Say("spaces.notices.retention.channel", "hasActor", named, "actor", data.Actor, "channel", data.Channel, "space", data.Space, "days", days)
	}
	return texts.Say("spaces.notices.retention.channels", "hasActor", named, "actor", data.Actor, "space", data.Space, "days", days)
}

// ownerNoticeMail returns the message for a notice; known is false for a notice this release does not have.
func ownerNoticeMail(language, to, notice string, data ownerNoticeData) (message mail.Message, known bool) {
	texts := locale.In(language)
	letter := mail.Letter{
		Language: texts.Language(),
		Greeting: texts.Say("letters.greeting"),
		Action:   &mail.Action{Label: texts.Say("letters.toSpace"), URL: data.Link},
		Notes:    []string{texts.Say("spaces.notices.why")},
	}
	hasActor, hasSubject := hasName(data.Actor), hasName(data.Subject)
	switch notice {
	case NoticeOwnerAppointed:
		letter.Subject = texts.Say("spaces.notices.appointed.subject", "space", data.Space)
		letter.Paragraphs = []string{texts.Say("spaces.notices.appointed.text",
			"hasActor", hasActor, "actor", data.Actor, "hasSubject", hasSubject, "subject", data.Subject, "space", data.Space)}
	case NoticeOwnerRevoked:
		letter.Subject = texts.Say("spaces.notices.revoked.subject", "space", data.Space)
		if data.Self {
			letter.Paragraphs = []string{texts.Say("spaces.notices.revoked.self", "hasActor", hasActor, "actor", data.Actor, "space", data.Space)}
		} else {
			letter.Paragraphs = []string{texts.Say("spaces.notices.revoked.text",
				"hasActor", hasActor, "actor", data.Actor, "hasSubject", hasSubject, "subject", data.Subject, "space", data.Space)}
		}
	case NoticeOwnerDeactivated:
		letter.Subject = texts.Say("spaces.notices.deactivated.subject", "space", data.Space)
		letter.Paragraphs = []string{texts.Say("spaces.notices.deactivated.text",
			"hasActor", hasActor, "actor", data.Actor, "hasSubject", hasSubject, "subject", data.Subject, "space", data.Space)}
	case NoticeOwnerReactivated:
		letter.Subject = texts.Say("spaces.notices.reactivated.subject", "space", data.Space)
		letter.Paragraphs = []string{texts.Say("spaces.notices.reactivated.text",
			"hasActor", hasActor, "actor", data.Actor, "hasSubject", hasSubject, "subject", data.Subject, "space", data.Space)}
	case NoticeSpaceDeleted, NoticeSpaceDeletedByOperator:
		// The worker sends this only while the space is deleted, so the deadline is known.
		deadline := ""
		if data.PurgeAt != nil {
			deadline = texts.Day(*data.PurgeAt)
		}
		letter.Subject = texts.Say("spaces.notices.deleted.subject", "space", data.Space)
		text := texts.Say("spaces.notices.deleted.text", "hasActor", hasActor, "actor", data.Actor, "space", data.Space)
		if notice == NoticeSpaceDeletedByOperator {
			text = texts.Say("spaces.notices.deleted.byOperator", "space", data.Space)
		}
		letter.Paragraphs = []string{text, texts.Say("spaces.notices.deleted.deadline", "date", deadline, "suspended", data.Suspended)}
	case NoticeSpaceRestored:
		letter.Subject = texts.Say("spaces.notices.restored.subject", "space", data.Space)
		letter.Paragraphs = []string{texts.Say("spaces.notices.restored.text",
			"hasActor", hasActor, "actor", data.Actor, "space", data.Space, "suspended", data.Suspended)}
	case NoticeChannelRetention, NoticeDirectRetention, NoticeRetentionOfChannel:
		// The worker sends this only while the period waits, so there is a day before which it can be taken back. A channel
		// has it in its own settings or, for an owner who does not belong to it, in those of the space.
		from := texts.Say("spaces.notices.retention.from", "date", texts.Day(data.From))
		if notice == NoticeRetentionOfChannel {
			from = texts.Say("spaces.notices.retention.channelFrom", "date", texts.Day(data.From))
		}
		letter.Subject = texts.Say("spaces.notices.retention.subject", "space", data.Space)
		letter.Paragraphs = []string{retentionText(texts, notice, data), from}
	case NoticeDomainLapsed:
		letter.Subject = texts.Say("spaces.notices.domain.subject", "domain", data.Domain, "space", data.Space)
		letter.Paragraphs = []string{
			texts.Say("spaces.notices.domain.text", "days", DomainGraceDays, "domain", data.Domain, "space", data.Space),
			texts.Say("spaces.notices.domain.again"),
		}
		// Nobody has done anything here, and it goes to the owners of this moment only.
		letter.Action.Label, letter.Notes = texts.Say("spaces.notices.domain.action"), []string{texts.Say("spaces.notices.domain.why")}
	default:
		return mail.Message{}, false
	}
	return letter.Message(to), true
}
