package imports

import (
	"context"
	"errors"
	"fmt"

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

func reportMail(language, to, space, link string, of openapi.SpaceImport, keptForever bool) mail.Message {
	if of.Status != openapi.SpaceImportDone {
		return failedMail(language, to, space, link)
	}
	texts := locale.In(language)
	paragraphs := []string{texts.Say("imports.done.text", "space", space)}
	if keptForever {
		paragraphs = append(paragraphs, texts.Say("imports.done.keptForever"))
	}
	contents := of.Contents
	var list []string
	// What there is none of is not mentioned.
	for _, line := range []struct {
		count int64
		text  string
	}{
		{int64(contents.Channels), texts.Say("imports.lines.channels", "count", contents.Channels)},
		{contents.Messages, texts.Say("imports.lines.messages", "count", contents.Messages)},
		{int64(contents.Members), texts.Say("imports.lines.members", "count", contents.Members)},
		{int64(contents.StandIns), texts.Say("imports.lines.standIns", "count", contents.StandIns)},
		{contents.Files, texts.Say("imports.lines.files", "count", contents.Files)},
		{contents.WorkspaceEmoji, texts.Say("imports.lines.emoji", "count", contents.WorkspaceEmoji)},
		{contents.LeftOut, texts.Say("imports.lines.leftOut", "count", contents.LeftOut)},
		{contents.Unreadable, texts.Say("imports.lines.unreadable", "count", contents.Unreadable)},
		{int64(contents.PrivateConversations), texts.Say("imports.lines.privateConversations", "count", contents.PrivateConversations)},
	} {
		if line.count > 0 {
			list = append(list, line.text)
		}
	}
	return mail.Letter{
		Language:   texts.Language(),
		Subject:    texts.Say("imports.done.subject", "space", space),
		Greeting:   texts.Say("letters.greeting"),
		Paragraphs: paragraphs,
		List:       list,
		Action:     &mail.Action{Label: texts.Say("imports.done.action"), URL: link},
		Notes:      []string{texts.Say("imports.why")},
	}.Message(to)
}

// failedMail says that an import ended without a result. Why, the settings of the space say (SpaceImport.failure).
func failedMail(language, to, space, link string) mail.Message {
	texts := locale.In(language)
	return mail.Letter{
		Language:   texts.Language(),
		Subject:    texts.Say("imports.failed.subject", "space", space),
		Greeting:   texts.Say("letters.greeting"),
		Paragraphs: []string{texts.Say("imports.failed.text", "space", space), texts.Say("imports.failed.reason")},
		Action:     &mail.Action{Label: texts.Say("imports.failed.action"), URL: link},
		Notes:      []string{texts.Say("imports.why")},
	}.Message(to)
}
