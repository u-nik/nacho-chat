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

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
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
)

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
}

func NewSignInMailWorker(pool *pgxpool.Pool, public *urls.Public, sender mail.Sender) *SignInMailWorker {
	return &SignInMailWorker{pool: pool, queries: dbgen.New(pool), public: public, sender: sender}
}

// Work makes the link and sends it. The secret is stored as a hash before the email goes; a retry after a failed
// delivery makes a new one, which replaces it.
func (w *SignInMailWorker) Work(ctx context.Context, job *river.Job[SignInLinkArgs]) error {
	var message *mail.Message
	err := pgx.BeginFunc(ctx, w.pool, func(tx pgx.Tx) error {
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
		built, ok := linkMail(language, link.Purpose, w.public.PasswordLink(token, link.Purpose == LinkResetPassword), link.ExpiresAt)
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
func linkMail(language, purpose, link string, expires time.Time) (mail.Message, bool) {
	minutes := int(LinkLifetime / time.Minute)
	german := language == locale.German
	var letter mail.Letter
	switch {
	case purpose == LinkRegister && german:
		letter = mail.Letter{
			Subject:    "Bestätige deine E-Mail-Adresse",
			Greeting:   "Hallo,",
			Paragraphs: []string{"jemand möchte mit dieser E-Mail-Adresse einen Account bei Nacho anlegen. Wenn du das warst, bestätige die Adresse und lege dein Passwort fest."},
			Action:     &mail.Action{Label: "Passwort festlegen", URL: link},
			Notes: []string{
				fmt.Sprintf("Der Link gilt %d Minuten und nur einmal.", minutes),
				"Wenn du keinen Account anlegen wolltest, kannst du diese E-Mail ignorieren.",
			},
		}
	case purpose == LinkRegister:
		letter = mail.Letter{
			Subject:    "Confirm your email address",
			Greeting:   "Hello,",
			Paragraphs: []string{"somebody wants to create an account on Nacho with this email address. If that was you, confirm the address and set your password."},
			Action:     &mail.Action{Label: "Set your password", URL: link},
			Notes: []string{
				fmt.Sprintf("The link is valid for %d minutes and once.", minutes),
				"If you did not want to create an account, you can ignore this email.",
			},
		}
	case purpose == LinkSetPassword && german:
		letter = mail.Letter{
			Subject:    "Dein Account bei Nacho",
			Greeting:   "Hallo,",
			Paragraphs: []string{"für dich wurde ein Account bei Nacho angelegt. Lege dein Passwort fest, um dich anzumelden."},
			Action:     &mail.Action{Label: "Passwort festlegen", URL: link},
			Notes:      []string{fmt.Sprintf("Der Link gilt %d Minuten und nur einmal.", minutes)},
		}
	case purpose == LinkSetPassword:
		letter = mail.Letter{
			Subject:    "Your account on Nacho",
			Greeting:   "Hello,",
			Paragraphs: []string{"an account on Nacho was created for you. Set your password to sign in."},
			Action:     &mail.Action{Label: "Set your password", URL: link},
			Notes:      []string{fmt.Sprintf("The link is valid for %d minutes and once.", minutes)},
		}
	case purpose == LinkResetPassword && german:
		letter = mail.Letter{
			Subject:    "Neues Passwort für Nacho",
			Greeting:   "Hallo,",
			Paragraphs: []string{"jemand hat ein neues Passwort für deinen Account bei Nacho angefordert. Wenn du das warst, lege es hier fest."},
			Action:     &mail.Action{Label: "Neues Passwort festlegen", URL: link},
			Notes: []string{
				fmt.Sprintf("Der Link gilt %d Minuten und nur einmal. Mit dem neuen Passwort endet jede Anmeldung deines Accounts.", minutes),
				"Wenn du kein neues Passwort wolltest, kannst du diese E-Mail ignorieren: dein Passwort bleibt, wie es ist.",
			},
		}
	case purpose == LinkResetPassword:
		letter = mail.Letter{
			Subject:    "A new password for Nacho",
			Greeting:   "Hello,",
			Paragraphs: []string{"somebody asked for a new password for your account on Nacho. If that was you, set it here."},
			Action:     &mail.Action{Label: "Set a new password", URL: link},
			Notes: []string{
				fmt.Sprintf("The link is valid for %d minutes and once. With the new password, every session of your account ends.", minutes),
				"If you did not ask for a new password, you can ignore this email: your password stays as it is.",
			},
		}
	default:
		return mail.Message{}, false
	}
	letter.Language = locale.English
	if german {
		letter.Language = locale.German
	}
	_ = expires
	return letter.Message(""), true
}

// noticeMail returns the email of a notice; ok is false for a notice this release does not have.
func noticeMail(language, notice string, public *urls.Public) (mail.Message, bool) {
	german := language == locale.German
	var letter mail.Letter
	switch {
	case notice == NoticeAlreadyRegistered && german:
		letter = mail.Letter{
			Subject:    "Du hast schon einen Account bei Nacho",
			Greeting:   "Hallo,",
			Paragraphs: []string{"jemand wollte mit dieser E-Mail-Adresse einen Account bei Nacho anlegen. Zu der Adresse gibt es schon einen. Melde dich an, oder lege ein neues Passwort fest, wenn du deins vergessen hast."},
			Action:     &mail.Action{Label: "Neues Passwort festlegen", URL: public.ForgotPassword()},
			Notes:      []string{"Wenn du das nicht warst, kannst du diese E-Mail ignorieren: an deinem Account ändert sich nichts."},
		}
	case notice == NoticeAlreadyRegistered:
		letter = mail.Letter{
			Subject:    "You already have an account on Nacho",
			Greeting:   "Hello,",
			Paragraphs: []string{"somebody wanted to create an account on Nacho with this email address. There is one already. Sign in, or set a new password if you forgot yours."},
			Action:     &mail.Action{Label: "Set a new password", URL: public.ForgotPassword()},
			Notes:      []string{"If that was not you, you can ignore this email: nothing changes about your account."},
		}
	case notice == NoticePasswordChanged && german:
		letter = mail.Letter{
			Subject:    "Dein Passwort bei Nacho wurde geändert",
			Greeting:   "Hallo,",
			Paragraphs: []string{"das Passwort deines Accounts bei Nacho wurde gerade geändert."},
			Action:     &mail.Action{Label: "Anmelden", URL: public.SignIn()},
			Notes:      []string{"Wenn du das nicht warst, lege sofort ein neues Passwort fest: auf der Anmeldeseite unter „Passwort vergessen?“."},
		}
	case notice == NoticePasswordChanged:
		letter = mail.Letter{
			Subject:    "Your password on Nacho was changed",
			Greeting:   "Hello,",
			Paragraphs: []string{"the password of your account on Nacho was just changed."},
			Action:     &mail.Action{Label: "Sign in", URL: public.SignIn()},
			Notes:      []string{"If that was not you, set a new password right away: on the sign-in page under “Forgot your password?”."},
		}
	default:
		return mail.Message{}, false
	}
	letter.Language = locale.English
	if german {
		letter.Language = locale.German
	}
	return letter.Message(""), true
}
