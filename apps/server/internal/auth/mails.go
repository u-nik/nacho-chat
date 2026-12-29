package auth

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The emails of the built-in sign-in (docs/specification.md 5.3), sent by worker. A job names a link or an account by
// its ID; the address is read when the email goes, and the secret of a link is made then and put into the email alone.

// SignInLinkArgs sends the link of a request in email_links. A request that was replaced or used meanwhile sends
// nothing.
type SignInLinkArgs struct {
	LinkID uuid.UUID `json:"linkId"`
}

func (SignInLinkArgs) Kind() string { return "sign_in_link" }

// QueueSignIn holds the emails of the sign-in: a queue of their own, which pods of the previous release do not work,
// so that none of them takes a job kind it does not know and fails it.
const QueueSignIn = "sign_in"

func (SignInLinkArgs) InsertOpts() river.InsertOpts { return river.InsertOpts{Queue: QueueSignIn} }

// What a notice about the sign-in tells an account (SignInNoticeArgs.Notice). The values are part of the job
// arguments.
const (
	// NoticeAlreadyRegistered: somebody asked to register an address that has an account.
	NoticeAlreadyRegistered = "already_registered"
	// NoticePasswordChanged: the password of the account changed.
	NoticePasswordChanged = "password_changed"
	// NoticeSecondFactorChanged: one-time codes or a passkey were set up or removed, or there are new recovery codes.
	NoticeSecondFactorChanged = "second_factor_changed"
	// NoticeEmailChanged: the address of the account changed; it goes to the old one (email_notices.kind).
	NoticeEmailChanged = "email_changed"
	// NoticeProviderLinked and NoticeProviderUnlinked: an identity provider was linked to the account, or unlinked.
	NoticeProviderLinked   = "provider_linked"
	NoticeProviderUnlinked = "provider_unlinked"
)

// EmailNoticeArgs sends a notice of email_notices to an address that is no longer the account's, and removes the row.
type EmailNoticeArgs struct {
	NoticeID uuid.UUID `json:"noticeId"`
}

func (EmailNoticeArgs) Kind() string { return "sign_in_email_notice" }

func (EmailNoticeArgs) InsertOpts() river.InsertOpts { return river.InsertOpts{Queue: QueueSignIn} }

// EmailNoticeWorker sends them.
type EmailNoticeWorker struct {
	river.WorkerDefaults[EmailNoticeArgs]
	queries *dbgen.Queries
	public  *urls.Public
	sender  mail.Sender
}

func NewEmailNoticeWorker(pool *pgxpool.Pool, public *urls.Public, sender mail.Sender) *EmailNoticeWorker {
	return &EmailNoticeWorker{queries: dbgen.New(pool), public: public, sender: sender}
}

// Work sends the notice, outside of a transaction, and removes the row once the mail server took it: a retry finds
// it again until then.
func (w *EmailNoticeWorker) Work(ctx context.Context, job *river.Job[EmailNoticeArgs]) error {
	notice, err := w.queries.GetEmailNotice(ctx, job.Args.NoticeID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load notice: %w", err)
	}
	account, err := w.queries.GetMailAccount(ctx, notice.AccountID)
	if errors.Is(err, pgx.ErrNoRows) {
		// Deleted meanwhile, and the notice with it.
		return nil
	}
	if err != nil {
		return fmt.Errorf("load account: %w", err)
	}
	built, ok := addressNoticeMail(locale.Resolve(account.Locale, ""), notice.Kind, account.Email, w.public)
	if !ok {
		return w.giveUp(ctx, job.Args.NoticeID, river.JobCancel(fmt.Errorf("unknown notice %q", notice.Kind)))
	}
	built.To = notice.Email
	if err := deliverSignInMail(ctx, w.sender, built); err != nil {
		var cancel *river.JobCancelError
		if errors.As(err, &cancel) || queue.LastAttempt(ctx, job.JobRow) {
			return w.giveUp(ctx, job.Args.NoticeID, err)
		}
		return err
	}
	// Also while the pod stops: a notice that is still there goes out a second time.
	noteCtx, cancel := queue.Lasting(ctx)
	defer cancel()
	if err := w.queries.DeleteEmailNotice(noteCtx, job.Args.NoticeID); err != nil {
		return fmt.Errorf("remove notice: %w", err)
	}
	return nil
}

// giveUp removes a notice that will not go out, so that the old address stays no longer than its job, and returns why.
func (w *EmailNoticeWorker) giveUp(ctx context.Context, noticeID uuid.UUID, reason error) error {
	if err := w.queries.DeleteEmailNotice(ctx, noticeID); err != nil {
		return errors.Join(reason, fmt.Errorf("remove notice: %w", err))
	}
	return reason
}

// addressNoticeMail returns the notice to an address that is no longer the account's.
func addressNoticeMail(language, kind, current string, public *urls.Public) (mail.Message, bool) {
	if kind != NoticeEmailChanged {
		return mail.Message{}, false
	}
	texts := locale.In(language)
	return mail.Letter{
		Language:   texts.Language(),
		Subject:    texts.Say("signIn.emailChanged.subject"),
		Greeting:   texts.Say("letters.greeting"),
		Paragraphs: []string{texts.Say("signIn.emailChanged.text", "email", current)},
		Action:     &mail.Action{Label: texts.Say("signIn.signIn"), URL: public.SignIn()},
		Notes:      []string{texts.Say("signIn.emailChanged.notYou")},
	}.Message(""), true
}

// SignInNoticeArgs tells an account about its sign-in.
type SignInNoticeArgs struct {
	AccountID uuid.UUID `json:"accountId"`
	Notice    string    `json:"notice"`
	// Language is that of the page the request came from; the account's own setting goes first.
	Language string `json:"language,omitempty"`
}

func (SignInNoticeArgs) Kind() string { return "sign_in_notice" }

func (SignInNoticeArgs) InsertOpts() river.InsertOpts { return river.InsertOpts{Queue: QueueSignIn} }

// SignInMailWorker sends both.
type SignInMailWorker struct {
	river.WorkerDefaults[SignInLinkArgs]
	pool    *pgxpool.Pool
	queries *dbgen.Queries
	public  *urls.Public
	sender  mail.Sender
	// providers names the providers of the built-in sign-in in the emails that link them.
	providers map[string]string
}

// WithProviderNames sets the names of the providers of the built-in sign-in, by their IDs, and returns w.
func (w *SignInMailWorker) WithProviderNames(names map[string]string) *SignInMailWorker {
	w.providers = names
	return w
}

func NewSignInMailWorker(pool *pgxpool.Pool, public *urls.Public, sender mail.Sender) *SignInMailWorker {
	return &SignInMailWorker{pool: pool, queries: dbgen.New(pool), public: public, sender: sender}
}

// Work makes the link and sends it. The secret is stored as a hash before the email goes; a retry after a failed
// delivery makes a new one, which replaces it.
func (w *SignInMailWorker) Work(ctx context.Context, job *river.Job[SignInLinkArgs]) error {
	var message *mail.Message
	err := db.InTx(ctx, w.pool, func(tx pgx.Tx) error {
		message = nil
		queries := w.queries.WithTx(tx)
		link, err := queries.GetEmailLinkToSend(ctx, job.Args.LinkID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load link: %w", err)
		}
		token, hash := secret.NewToken()
		if err := queries.SetEmailLinkToken(ctx, dbgen.SetEmailLinkTokenParams{ID: link.ID, TokenHash: hash}); err != nil {
			return fmt.Errorf("store link: %w", err)
		}
		language := locale.Resolve(link.AccountLocale, link.Locale)
		target := w.public.PasswordLink(token, link.Purpose == LinkResetPassword)
		if link.Purpose == LinkChangeEmail {
			target = w.public.ConfirmEmailLink(token)
		}
		built, ok := linkMail(language, link.Purpose, target)
		if link.Purpose == LinkIdentity {
			name := w.providers[link.Provider]
			if name == "" {
				name = link.Provider
			}
			built, ok = identityLinkMail(language, w.public.IdentityLink(token), link.AccountID != nil, name), true
		}
		if !ok {
			return river.JobCancel(fmt.Errorf("link of purpose %q has no email", link.Purpose))
		}
		message = &built
		message.To = link.Email
		return nil
	})
	if err != nil || message == nil {
		return err
	}
	return deliverSignInMail(ctx, w.sender, *message)
}

// SignInNoticeWorker sends the notices.
type SignInNoticeWorker struct {
	river.WorkerDefaults[SignInNoticeArgs]
	queries *dbgen.Queries
	public  *urls.Public
	sender  mail.Sender
}

func NewSignInNoticeWorker(pool *pgxpool.Pool, public *urls.Public, sender mail.Sender) *SignInNoticeWorker {
	return &SignInNoticeWorker{queries: dbgen.New(pool), public: public, sender: sender}
}

func (w *SignInNoticeWorker) Work(ctx context.Context, job *river.Job[SignInNoticeArgs]) error {
	account, err := w.queries.GetMailAccount(ctx, job.Args.AccountID)
	if errors.Is(err, pgx.ErrNoRows) {
		// Deleted meanwhile: nobody to tell.
		return nil
	}
	if err != nil {
		return fmt.Errorf("load account: %w", err)
	}
	built, ok := noticeMail(locale.Resolve(account.Locale, job.Args.Language), job.Args.Notice, w.public)
	if !ok {
		return river.JobCancel(fmt.Errorf("unknown notice %q", job.Args.Notice))
	}
	built.To = account.Email
	return deliverSignInMail(ctx, w.sender, built)
}

// deliverSignInMail sends a message as the last step of a job; what the mail server refuses for good is not tried
// again.
func deliverSignInMail(ctx context.Context, sender mail.Sender, message mail.Message) error {
	err := sender.Send(ctx, message)
	if mail.Permanent(err) {
		return river.JobCancel(err)
	}
	return err
}

// linkMail returns the email of a link; ok is false for a purpose without one here.
func linkMail(language, purpose, link string) (mail.Message, bool) {
	minutes := int(LinkLifetime / time.Minute)
	texts := locale.In(language)
	letter := mail.Letter{Language: texts.Language(), Greeting: texts.Say("letters.greeting"), Action: &mail.Action{URL: link}}
	switch purpose {
	case LinkRegister:
		letter.Subject = texts.Say("signIn.register.subject")
		letter.Paragraphs = []string{texts.Say("signIn.register.text")}
		letter.Action.Label = texts.Say("signIn.setPassword")
		letter.Notes = []string{texts.Say("signIn.valid", "minutes", minutes), texts.Say("signIn.ignoreNewAccount")}
	case LinkSetPassword:
		letter.Subject = texts.Say("signIn.created.subject")
		letter.Paragraphs = []string{texts.Say("signIn.created.text")}
		letter.Action.Label = texts.Say("signIn.setPassword")
		letter.Notes = []string{texts.Say("signIn.valid", "minutes", minutes)}
	case LinkChangeEmail:
		letter.Subject = texts.Say("signIn.changeEmail.subject")
		letter.Paragraphs = []string{texts.Say("signIn.changeEmail.text")}
		letter.Action.Label = texts.Say("signIn.confirmAddress")
		letter.Notes = []string{texts.Say("signIn.changeEmail.valid", "minutes", minutes), texts.Say("signIn.changeEmail.ignore")}
	case LinkResetPassword:
		letter.Subject = texts.Say("signIn.reset.subject")
		letter.Paragraphs = []string{texts.Say("signIn.reset.text")}
		letter.Action.Label = texts.Say("signIn.setNewPassword")
		letter.Notes = []string{texts.Say("signIn.reset.valid", "minutes", minutes), texts.Say("signIn.reset.ignore")}
	default:
		return mail.Message{}, false
	}
	return letter.Message(""), true
}

// noticeMail returns the email of a notice; ok is false for a notice this release does not have.
func noticeMail(language, notice string, public *urls.Public) (mail.Message, bool) {
	texts := locale.In(language)
	letter := mail.Letter{
		Language: texts.Language(),
		Greeting: texts.Say("letters.greeting"),
		Action:   &mail.Action{Label: texts.Say("signIn.signIn"), URL: public.SignIn()},
	}
	switch notice {
	case NoticeAlreadyRegistered:
		letter.Subject = texts.Say("signIn.registered.subject")
		letter.Paragraphs = []string{texts.Say("signIn.registered.text")}
		letter.Action = &mail.Action{Label: texts.Say("signIn.setNewPassword"), URL: public.ForgotPassword()}
		letter.Notes = []string{texts.Say("signIn.registered.ignore")}
	case NoticeProviderLinked:
		letter.Subject = texts.Say("signIn.linked.subject")
		letter.Paragraphs = []string{texts.Say("signIn.linked.text")}
		letter.Notes = []string{texts.Say("signIn.linked.notYou")}
	case NoticeProviderUnlinked:
		letter.Subject = texts.Say("signIn.unlinked.subject")
		letter.Paragraphs = []string{texts.Say("signIn.unlinked.text")}
		letter.Notes = []string{texts.Say("signIn.unlinked.notYou")}
	case NoticeSecondFactorChanged:
		letter.Subject = texts.Say("signIn.secondFactor.subject")
		letter.Paragraphs = []string{texts.Say("signIn.secondFactor.text")}
		letter.Notes = []string{texts.Say("signIn.setPasswordNow")}
	case NoticePasswordChanged:
		letter.Subject = texts.Say("signIn.passwordChanged.subject")
		letter.Paragraphs = []string{texts.Say("signIn.passwordChanged.text")}
		letter.Notes = []string{texts.Say("signIn.setPasswordNow")}
	default:
		return mail.Message{}, false
	}
	return letter.Message(""), true
}

// identityLinkMail returns the email with the link that links an identity of the provider called name to the account
// of the address (existing), or creates the account for it.
func identityLinkMail(language, link string, existing bool, name string) mail.Message {
	minutes := int(LinkLifetime / time.Minute)
	texts := locale.In(language)
	letter := mail.Letter{Language: texts.Language(), Greeting: texts.Say("letters.greeting")}
	if existing {
		letter.Subject = texts.Say("signIn.link.subject", "provider", name)
		letter.Paragraphs = []string{texts.Say("signIn.link.text", "provider", name)}
		letter.Action = &mail.Action{Label: texts.Say("signIn.link.action", "provider", name), URL: link}
		letter.Notes = []string{texts.Say("signIn.link.valid", "minutes", minutes), texts.Say("signIn.link.ignore")}
	} else {
		letter.Subject = texts.Say("signIn.register.subject")
		letter.Paragraphs = []string{texts.Say("signIn.registerWith.text", "provider", name)}
		letter.Action = &mail.Action{Label: texts.Say("signIn.confirmAddress"), URL: link}
		letter.Notes = []string{texts.Say("signIn.registerWith.valid", "minutes", minutes), texts.Say("signIn.ignoreNewAccount")}
	}
	return letter.Message("")
}
