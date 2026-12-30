package spaces

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// InvitationEmailArgs sends the e-mail of an invitation. api inserts the job in the transaction that
// writes the invitation; worker repeats it until the mail server has taken the message.
type InvitationEmailArgs struct {
	SpaceID      uuid.UUID `json:"spaceId"`
	InvitationID uuid.UUID `json:"invitationId"`
	// Token is the token of the link, sealed (secret.Box). The invitation itself only holds its hash.
	Token []byte `json:"token"`
	// Language is what the inviting person reads; it applies unless the invited address belongs to an
	// account that has chosen a language.
	Language string `json:"language"`
}

func (InvitationEmailArgs) Kind() string { return "invitation_email" }

type InvitationEmailWorker struct {
	river.WorkerDefaults[InvitationEmailArgs]
	tenants *tenant.Tenants
	box     *secret.Box
	public  *urls.Public
	sender  mail.Sender
	// registration says whether the invited address may register, which the e-mail tells.
	registration installation.Registration
}

func NewInvitationEmailWorker(tenants *tenant.Tenants, box *secret.Box, public *urls.Public, sender mail.Sender, registration installation.Registration) *InvitationEmailWorker {
	return &InvitationEmailWorker{tenants: tenants, box: box, public: public, sender: sender, registration: registration}
}

func (w *InvitationEmailWorker) Work(ctx context.Context, job *river.Job[InvitationEmailArgs]) error {
	token, err := w.box.Open(purposeInvitationToken, job.Args.Token)
	if err != nil {
		// No key here opens it; the job is tried again, which helps as soon as the key is back (secret.Box).
		return errors.New("token of invitation cannot be opened")
	}
	hash, ok := secret.HashToken(string(token))
	if !ok {
		return river.JobCancel(errors.New("token of invitation is malformed"))
	}

	var message *mail.Message
	err = w.tenants.InSpaceAsSystem(ctx, job.Args.SpaceID, func(scope *tenant.Scope) error {
		message = nil
		invitation, err := scope.Queries.GetInvitationForDelivery(ctx, dbgen.GetInvitationForDeliveryParams{
			SpaceID: job.Args.SpaceID,
			ID:      job.Args.InvitationID,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			// Accepted, revoked or run out since, or the space is deleted: nothing to send.
			return nil
		}
		if err != nil {
			return fmt.Errorf("load invitation: %w", err)
		}
		// Sent again since: the link of this job is dead, and the job of the renewal sends the new one.
		if invitation.Email == nil || !bytes.Equal(invitation.TokenHash, hash) {
			return nil
		}
		setting, err := scope.Queries.GetLocaleByEmail(ctx, *invitation.Email)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("look up language of invited address: %w", err)
		}
		built := invitationMail(locale.Resolve(setting, job.Args.Language), *invitation.Email, invitationMailData{
			Space:       invitation.SpaceName,
			Inviter:     invitation.InvitedByName,
			Link:        w.public.Invitation(string(token)),
			ExpiresAt:   invitation.ExpiresAt,
			MayRegister: w.registration.Allows(*invitation.Email),
		})
		message = &built
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	if message == nil {
		return nil
	}
	// Outside of the transaction: a slow mail server must not hold a connection to the database.
	return deliver(ctx, w.sender, *message)
}

// deliver sends a message as the last step of a job. What the mail server refuses for good is not tried
// again: the address does not exist or does not take mail, and a later attempt changes nothing about that.
func deliver(ctx context.Context, sender mail.Sender, message mail.Message) error {
	err := sender.Send(ctx, message)
	if mail.Permanent(err) {
		return river.JobCancel(err)
	}
	return err
}

// What owners of a space are told about by e-mail, so that nothing among equals happens unnoticed
// (docs/specification.md 3.3). The values are part of the job arguments.
const (
	NoticeOwnerAppointed   = "owner_appointed"
	NoticeOwnerRevoked     = "owner_revoked"
	NoticeOwnerDeactivated = "owner_deactivated"
	NoticeOwnerReactivated = "owner_reactivated"
	NoticeSpaceDeleted     = "space_deleted"
	NoticeSpaceRestored    = "space_restored"
	// NoticeSpaceDeletedByOperator is the same for a deletion by a platform admin, whom it does not name (3.37).
	NoticeSpaceDeletedByOperator = "space_deleted_by_operator"
	// A period that deletes messages sooner is set and waits (docs/specification.md 3.35): for the channels of the
	// space, for its direct messages, or for one channel.
	NoticeChannelRetention   = "channel_retention"
	NoticeDirectRetention    = "direct_retention"
	NoticeRetentionOfChannel = "retention_of_channel"
	// NoticeDomainLapsed comes from no member: the record of a domain has been missing for too long (3.36).
	NoticeDomainLapsed = "domain_lapsed"
)

// maxNoticeRecipients bounds how many owners one change writes to (ListOwnerAccounts).
const maxNoticeRecipients = 100

// OwnerNoticeArgs tells one owner about a change. People are named by id only; worker looks up names and
// the address when it sends.
type OwnerNoticeArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	// Recipient is an account.
	Recipient uuid.UUID `json:"recipient"`
	Notice    string    `json:"notice"`
	// Actor is the member who made the change, Subject the member it is about (uuid.Nil if the space itself).
	Actor   uuid.UUID `json:"actor"`
	Subject uuid.UUID `json:"subject"`
	// Domain is the domain of the space it is about; uuid.Nil for every other notice.
	Domain   uuid.UUID `json:"domain,omitzero"`
	Language string    `json:"language"`
	// Channel is the channel a new period is for, and From when that applies: the notice tells of nothing that was taken
	// back or changed again before it goes out.
	Channel uuid.UUID  `json:"channel,omitzero"`
	From    *time.Time `json:"from,omitempty"`
}

func (OwnerNoticeArgs) Kind() string { return "owner_notice" }

// notifyOwners queues a notice for every owner of the space, as of this transaction, and for also if given:
// somebody who just stopped being an owner is told as well.
func (s *Service) notifyOwners(ctx context.Context, scope *tenant.Scope, notice string, subject uuid.UUID, also *uuid.UUID, actor Actor) error {
	return s.queueNotices(ctx, scope, OwnerNoticeArgs{Notice: notice, Subject: subject}, also, actor)
}

// queueNotices queues what notice says for every owner of the space and for also, as notifyOwners does: the member of
// scope did it, and actor says in which language.
func (s *Service) queueNotices(ctx context.Context, scope *tenant.Scope, notice OwnerNoticeArgs, also *uuid.UUID, actor Actor) error {
	language, err := languageOf(ctx, scope.Queries, actor)
	if err != nil {
		return err
	}
	notice.Actor, notice.Language = scope.Member.ID, language
	return s.queueOwnerNotices(ctx, scope, notice, also)
}

// queueOwnerNotices queues notice for every owner of the space, as of this transaction, and for also if given. Without
// a language in it, whoever has not chosen one gets the notice in the one of last resort: worker acted, and no browser
// could say.
func (s *Service) queueOwnerNotices(ctx context.Context, scope *tenant.Scope, notice OwnerNoticeArgs, also *uuid.UUID) error {
	owners, err := scope.Queries.ListOwnerAccounts(ctx, scope.Space.ID)
	if err != nil {
		return fmt.Errorf("list owners: %w", err)
	}
	if len(owners) == maxNoticeRecipients {
		slog.WarnContext(ctx, "space has more owners than a notice reaches", "spaceId", scope.Space.ID, "notice", notice.Notice)
	}
	recipients := make([]uuid.UUID, 0, len(owners)+1)
	seen := map[uuid.UUID]bool{}
	for _, owner := range owners {
		recipients = append(recipients, owner.ID)
		seen[owner.ID] = true
	}
	if also != nil && !seen[*also] {
		recipients = append(recipients, *also)
	}
	notice.SpaceID = scope.Space.ID
	for _, recipient := range recipients {
		notice.Recipient = recipient
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, notice, nil); err != nil {
			return fmt.Errorf("queue notice to owner: %w", err)
		}
	}
	return nil
}

type OwnerNoticeWorker struct {
	river.WorkerDefaults[OwnerNoticeArgs]
	tenants *tenant.Tenants
	public  *urls.Public
	sender  mail.Sender
}

func NewOwnerNoticeWorker(tenants *tenant.Tenants, public *urls.Public, sender mail.Sender) *OwnerNoticeWorker {
	return &OwnerNoticeWorker{tenants: tenants, public: public, sender: sender}
}

// nameOf returns the name a member goes by; empty for nobody and for a member whose account is gone.
func nameOf(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) (string, error) {
	if memberID == uuid.Nil {
		return "", nil
	}
	row, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: scope.Space.ID, ID: memberID})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("load member: %w", err)
	}
	return memberName(row.DisplayName, row.AccountName), nil
}

func (w *OwnerNoticeWorker) Work(ctx context.Context, job *river.Job[OwnerNoticeArgs]) error {
	args := job.Args
	var message *mail.Message
	var recipient dbgen.GetMailRecipientRow
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		message = nil
		var err error
		recipient, err = scope.Queries.GetMailRecipient(ctx, args.Recipient)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load recipient: %w", err)
		}
		actor, err := nameOf(ctx, scope, args.Actor)
		if err != nil {
			return err
		}
		subject, err := nameOf(ctx, scope, args.Subject)
		if err != nil {
			return err
		}
		// Restored before the notice went out: there is no deadline to name any more, and the notice about
		// the restoring says the rest.
		if (args.Notice == NoticeSpaceDeleted || args.Notice == NoticeSpaceDeletedByOperator) && scope.Space.PurgeAt == nil {
			return nil
		}
		data := ownerNoticeData{
			Space:     scope.Space.Name,
			Actor:     actor,
			Subject:   subject,
			Self:      args.Actor == args.Subject,
			Link:      w.public.Space(scope.Space.Slug),
			PurgeAt:   scope.Space.PurgeAt,
			Suspended: scope.Space.SuspendedAt != nil,
		}
		if args.From != nil {
			waits, err := noticedRetention(ctx, scope, args, &data)
			if err != nil || !waits {
				return err
			}
		}
		if args.Notice == NoticeDomainLapsed {
			domain, err := scope.Queries.GetSpaceDomain(ctx, dbgen.GetSpaceDomainParams{SpaceID: args.SpaceID, ID: args.Domain})
			if errors.Is(err, pgx.ErrNoRows) || err == nil && domain.State != domainLapsed || !tenant.InUse(scope.Space) {
				// An owner removed the domain or proved it again before the notice went out, or the space is not in use.
				return nil
			}
			if err != nil {
				return fmt.Errorf("load domain: %w", err)
			}
			data.Domain, data.Link = domain.Display, w.public.SpaceSettings(scope.Space.Slug)
		}
		built, known := ownerNoticeMail(locale.Resolve(recipient.Locale, args.Language), recipient.Email, args.Notice, data)
		if !known {
			// A notice of a newer release, queued while both run side by side. It stays in the queue for a
			// worker that knows it.
			return fmt.Errorf("unknown notice %q", args.Notice)
		}
		message = &built
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	if message == nil {
		return nil
	}
	// The account's own address (docs/specification.md 5.3); without one, nowhere to write to.
	if recipient.Email == "" {
		return nil
	}
	message.To = recipient.Email
	return deliver(ctx, w.sender, *message)
}
