package imports

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// ReportArgs writes whoever started an import what became of it: what is there now and what is not, or that it failed.
type ReportArgs struct {
	SpaceID  uuid.UUID `json:"spaceId"`
	ImportID uuid.UUID `json:"importId"`
	// The channels got "keep forever" as a period of their own, because the space deletes old messages. An owner may have
	// set that while the import ran, so that its preview did not say so (chat.PublishImported).
	KeptForever bool `json:"keptForever,omitempty"`
}

func (ReportArgs) Kind() string { return "import_report" }

func (s *Service) queueReport(ctx context.Context, scope *tenant.Scope, args ReportArgs) error {
	args.SpaceID = scope.Space.ID
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, args, nil); err != nil {
		return fmt.Errorf("queue report of import: %w", err)
	}
	return nil
}

type ReportWorker struct {
	river.WorkerDefaults[ReportArgs]
	*Service
	public *urls.Public
	sender mail.Sender
}

func NewReportWorker(service *Service, public *urls.Public, sender mail.Sender) *ReportWorker {
	return &ReportWorker{Service: service, public: public, sender: sender}
}

func (w *ReportWorker) Work(ctx context.Context, job *river.Job[ReportArgs]) error {
	message, err := w.write(ctx, job.Args)
	if errors.Is(err, tenant.ErrSpaceGone) || (err == nil && message == nil) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := w.sender.Send(ctx, *message); err != nil {
		if mail.Permanent(err) {
			return river.JobCancel(err)
		}
		return err
	}
	return nil
}

// write returns the report, nil if there is nobody to read it.
func (w *ReportWorker) write(ctx context.Context, args ReportArgs) (*mail.Message, error) {
	var message *mail.Message
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		message = nil
		found, err := find(ctx, scope, args.ImportID)
		if err != nil {
			return err
		}
		starter, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: args.SpaceID, ID: found.CreatedBy})
		if err != nil {
			return fmt.Errorf("load who started the import: %w", err)
		}
		// Whoever has left the space, or lost it, has no business with what is in it any more.
		if starter.Status != "active" || starter.AccountID == nil || scope.Space.DeletedAt != nil {
			return nil
		}
		recipient, err := scope.Queries.GetMailRecipient(ctx, *starter.AccountID)
		if isNoRows(err) || (err == nil && recipient.Email == "") {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load recipient: %w", err)
		}
		shown, err := w.show(ctx, scope, found)
		if err != nil {
			return err
		}
		written := reportMail(locale.Resolve(recipient.Locale, found.Language), recipient.Email, scope.Space.Name, w.public.Imports(scope.Space.Slug), shown[0], args.KeptForever)
		message = &written
		return nil
	})
	return message, err
}

// number writes a number as the language does.
func number(language string, value int64) string {
	digits, separator := strconv.FormatInt(value, 10), ","
	if language == locale.German {
		separator = "."
	}
	var out strings.Builder
	for i, digit := range digits {
		if i > 0 && (len(digits)-i)%3 == 0 {
			out.WriteString(separator)
		}
		out.WriteRune(digit)
	}
	return out.String()
}

// line is what a report says about a number, for one and for several; without any, it says nothing.
type line struct {
	count     int64
	one, many string
}

func lines(language string, of ...line) []string {
	var said []string
	for _, one := range of {
		switch one.count {
		case 0:
		case 1:
			said = append(said, one.one)
		default:
			said = append(said, fmt.Sprintf(one.many, number(language, one.count)))
		}
	}
	return said
}

func reportMail(language, to, space, link string, of openapi.SpaceImport, keptForever bool) mail.Message {
	german := language == locale.German
	if of.Status != openapi.SpaceImportDone {
		return failedMail(language, to, space, link)
	}
	contents := of.Contents
	if german {
		paragraphs := []string{fmt.Sprintf("die Channels aus Slack sind jetzt im Space „%s“: für alle Mitglieder zu finden, mit dir als erstem Mitglied. Niemand wurde benachrichtigt.", space)}
		if keptForever {
			paragraphs = append(paragraphs, "Der Space hat eine Frist, nach der er Nachrichten in Channels löscht. Für die importierten Channels gilt sie nicht: Jeder bewahrt seine Nachrichten unbegrenzt auf, bis ein Owner in den Einstellungen des Channels unter „Aufbewahrung“ eine andere Frist setzt.")
		}
		return mail.Letter{
			Language:   locale.German,
			Subject:    fmt.Sprintf("Der Import in den Space „%s“ ist fertig", space),
			Greeting:   "Hallo,",
			Paragraphs: paragraphs,
			List: lines(language,
				line{int64(contents.Channels), "Importiert: 1 Channel", "Importiert: %s Channels"},
				line{contents.Messages, "Importiert: 1 Nachricht", "Importiert: %s Nachrichten"},
				line{int64(contents.Members), "Von 1 Person, die hier Mitglied ist", "Von %s Personen, die hier Mitglied sind"},
				line{int64(contents.StandIns), "Von 1 Person oder App, die hier kein Mitglied ist", "Von %s Personen und Apps, die hier kein Mitglied sind"},
				line{contents.Files, "Nicht importiert: 1 Datei, ihre Nachricht nennt sie", "Nicht importiert: %s Dateien, ihre Nachrichten nennen sie"},
				line{contents.WorkspaceEmoji, "Nicht importiert: 1 Reaktion mit einem eigenen Emoji des Workspace", "Nicht importiert: %s Reaktionen mit eigenen Emojis des Workspace"},
				line{contents.LeftOut, "Weggelassen: 1 Hinweis von Slack selbst", "Weggelassen: %s Hinweise von Slack selbst"},
				line{contents.Unreadable, "Nicht lesbar: 1 Eintrag", "Nicht lesbar: %s Einträge"},
				line{int64(contents.PrivateConversations), "Nicht importiert: 1 privates Gespräch", "Nicht importiert: %s private Gespräche"},
			),
			Action: &mail.Action{Label: "Zum Bericht", URL: link},
			Notes:  []string{"Du bekommst diese Nachricht, weil du den Import gestartet hast."},
		}.Message(to)
	}
	paragraphs := []string{fmt.Sprintf("the channels from Slack are now in the space “%s”: every member can find them, and you are their first member. Nobody was notified.", space)}
	if keptForever {
		paragraphs = append(paragraphs, "The space has a period after which it deletes messages in channels. It does not apply to the imported channels: each of them keeps its messages forever, until an owner sets another period in the settings of the channel, under “Retention”.")
	}
	return mail.Letter{
		Language:   locale.English,
		Subject:    fmt.Sprintf("The import into the space “%s” is finished", space),
		Greeting:   "Hello,",
		Paragraphs: paragraphs,
		List: lines(language,
			line{int64(contents.Channels), "Imported: 1 channel", "Imported: %s channels"},
			line{contents.Messages, "Imported: 1 message", "Imported: %s messages"},
			line{int64(contents.Members), "From 1 person who is a member here", "From %s people who are members here"},
			line{int64(contents.StandIns), "From 1 person or app that is no member here", "From %s people and apps that are no members here"},
			line{contents.Files, "Not imported: 1 file; its message names it", "Not imported: %s files; their messages name them"},
			line{contents.WorkspaceEmoji, "Not imported: 1 reaction with a custom emoji of the workspace", "Not imported: %s reactions with custom emoji of the workspace"},
			line{contents.LeftOut, "Left out: 1 note by Slack itself", "Left out: %s notes by Slack itself"},
			line{contents.Unreadable, "Not readable: 1 entry", "Not readable: %s entries"},
			line{int64(contents.PrivateConversations), "Not imported: 1 private conversation", "Not imported: %s private conversations"},
		),
		Action: &mail.Action{Label: "Open the report", URL: link},
		Notes:  []string{"You get this message because you started the import."},
	}.Message(to)
}

// failedMail says that an import ended without a result. Why, the settings of the space say (SpaceImport.failure).
func failedMail(language, to, space, link string) mail.Message {
	if language == locale.German {
		return mail.Letter{
			Language: locale.German,
			Subject:  fmt.Sprintf("Der Import in den Space „%s“ ist fehlgeschlagen", space),
			Greeting: "Hallo,",
			Paragraphs: []string{
				fmt.Sprintf("der Import aus Slack in den Space „%s“ ließ sich nicht zu Ende bringen. Im Space hat sich nichts geändert.", space),
				"Woran es lag, steht auf der Seite des Imports. Dort kannst du auch einen neuen beginnen.",
			},
			Action: &mail.Action{Label: "Zum Import", URL: link},
			Notes:  []string{"Du bekommst diese Nachricht, weil du den Import gestartet hast."},
		}.Message(to)
	}
	return mail.Letter{
		Language: locale.English,
		Subject:  fmt.Sprintf("The import into the space “%s” has failed", space),
		Greeting: "Hello,",
		Paragraphs: []string{
			fmt.Sprintf("the import from Slack into the space “%s” could not be finished. Nothing in the space has changed.", space),
			"The page of the import says why. You can also begin a new one there.",
		},
		Action: &mail.Action{Label: "Open the import", URL: link},
		Notes:  []string{"You get this message because you started the import."},
	}.Message(to)
}
