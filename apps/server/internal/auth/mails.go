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
	letter := mail.Letter{
		Language:   locale.English,
		Subject:    "The email address of your account on Nacho changed",
		Greeting:   "Hello,",
		Paragraphs: []string{fmt.Sprintf("the email address of your account on Nacho was changed to %s. This address no longer signs in.", current)},
		Action:     &mail.Action{Label: "Sign in", URL: public.SignIn()},
		Notes:      []string{"If that was not you, sign in with the new address if you can, and change your password; otherwise ask whoever runs this installation for help."},
	}
	if language == locale.German {
		letter = mail.Letter{
			Language:   locale.German,
			Subject:    "Die E-Mail-Adresse deines Accounts bei Nacho wurde geändert",
			Greeting:   "Hallo,",
			Paragraphs: []string{fmt.Sprintf("die E-Mail-Adresse deines Accounts bei Nacho wurde in %s geändert. Mit dieser Adresse meldest du dich nicht mehr an.", current)},
			Action:     &mail.Action{Label: "Anmelden", URL: public.SignIn()},
			Notes:      []string{"Wenn du das nicht warst, melde dich mit der neuen Adresse an, wenn du kannst, und ändere dein Passwort; sonst bitte, wer diese Installation betreibt, um Hilfe."},
		}
	}
	return letter.Message(""), true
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
	case purpose == LinkChangeEmail && german:
		letter = mail.Letter{
			Subject:    "Bestätige deine neue E-Mail-Adresse",
			Greeting:   "Hallo,",
			Paragraphs: []string{"diese Adresse soll die neue E-Mail-Adresse eines Accounts bei Nacho werden. Wenn du das warst, bestätige sie."},
			Action:     &mail.Action{Label: "Adresse bestätigen", URL: link},
			Notes: []string{
				fmt.Sprintf("Der Link gilt %d Minuten und nur einmal. Bis dahin bleibt die bisherige Adresse.", minutes),
				"Wenn du das nicht warst, kannst du diese E-Mail ignorieren.",
			},
		}
	case purpose == LinkChangeEmail:
		letter = mail.Letter{
			Subject:    "Confirm your new email address",
			Greeting:   "Hello,",
			Paragraphs: []string{"this address is to become the new email address of an account on Nacho. If that was you, confirm it."},
			Action:     &mail.Action{Label: "Confirm the address", URL: link},
			Notes: []string{
				fmt.Sprintf("The link is valid for %d minutes and once. Until then the previous address stays.", minutes),
				"If that was not you, you can ignore this email.",
			},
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
	case notice == NoticeProviderLinked && german:
		letter = mail.Letter{
			Subject:    "Neue Anmeldung bei deinem Account bei Nacho",
			Greeting:   "Hallo,",
			Paragraphs: []string{"mit deinem Account bei Nacho wurde gerade eine Anmeldung über einen Anbieter verbunden. Wer sich dort anmeldet, meldet sich jetzt auch bei dir an."},
			Action:     &mail.Action{Label: "Anmelden", URL: public.SignIn()},
			Notes:      []string{"Wenn du das nicht warst, trenne die Verbindung in den Einstellungen deines Accounts und lege ein neues Passwort fest."},
		}
	case notice == NoticeProviderLinked:
		letter = mail.Letter{
			Subject:    "A new way into your account on Nacho",
			Greeting:   "Hello,",
			Paragraphs: []string{"a sign-in through a provider was just linked to your account on Nacho. Whoever signs in there now signs in to your account as well."},
			Action:     &mail.Action{Label: "Sign in", URL: public.SignIn()},
			Notes:      []string{"If that was not you, unlink it in the settings of your account and set a new password."},
		}
	case notice == NoticeProviderUnlinked && german:
		letter = mail.Letter{
			Subject:    "Eine Anmeldung bei deinem Account bei Nacho wurde getrennt",
			Greeting:   "Hallo,",
			Paragraphs: []string{"von deinem Account bei Nacho wurde gerade eine Anmeldung über einen Anbieter getrennt."},
			Action:     &mail.Action{Label: "Anmelden", URL: public.SignIn()},
			Notes:      []string{"Wenn du das nicht warst, melde dich an und prüfe die Einstellungen deines Accounts."},
		}
	case notice == NoticeProviderUnlinked:
		letter = mail.Letter{
			Subject:    "A way into your account on Nacho was removed",
			Greeting:   "Hello,",
			Paragraphs: []string{"a sign-in through a provider was just unlinked from your account on Nacho."},
			Action:     &mail.Action{Label: "Sign in", URL: public.SignIn()},
			Notes:      []string{"If that was not you, sign in and check the settings of your account."},
		}
	case notice == NoticeSecondFactorChanged && german:
		letter = mail.Letter{
			Subject:    "Die Zwei-Faktor-Anmeldung deines Accounts hat sich geändert",
			Greeting:   "Hallo,",
			Paragraphs: []string{"bei deinem Account bei Nacho wurden gerade die Einmalcodes oder ein Passkey eingerichtet oder entfernt, oder es gibt neue Wiederherstellungscodes."},
			Action:     &mail.Action{Label: "Anmelden", URL: public.SignIn()},
			Notes:      []string{"Wenn du das nicht warst, lege sofort ein neues Passwort fest: auf der Anmeldeseite unter „Passwort vergessen?“."},
		}
	case notice == NoticeSecondFactorChanged:
		letter = mail.Letter{
			Subject:    "The two-factor sign-in of your account changed",
			Greeting:   "Hello,",
			Paragraphs: []string{"one-time codes or a passkey were just set up or removed for your account on Nacho, or it got new recovery codes."},
			Action:     &mail.Action{Label: "Sign in", URL: public.SignIn()},
			Notes:      []string{"If that was not you, set a new password right away: on the sign-in page under “Forgot your password?”."},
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

// identityLinkMail returns the email with the link that links an identity of the provider called name to the account
// of the address (existing), or creates the account for it.
func identityLinkMail(language, link string, existing bool, name string) mail.Message {
	minutes := int(LinkLifetime / time.Minute)
	german := language == locale.German
	var letter mail.Letter
	switch {
	case existing && german:
		letter = mail.Letter{
			Subject:    fmt.Sprintf("%s mit deinem Account bei Nacho verbinden", name),
			Greeting:   "Hallo,",
			Paragraphs: []string{fmt.Sprintf("jemand hat sich mit %s angemeldet und dabei diese E-Mail-Adresse genannt, zu der es schon einen Account bei Nacho gibt. Wenn du das warst, verbinde beide; danach meldest du dich auch mit %s an.", name, name)},
			Action:     &mail.Action{Label: fmt.Sprintf("%s verbinden", name), URL: link},
			Notes: []string{
				fmt.Sprintf("Der Link gilt %d Minuten und nur einmal. Öffne ihn in dem Browser, in dem du dich angemeldet hast; in jedem anderen meldest du dich erst bei deinem Account an.", minutes),
				"Wenn du das nicht warst, bestätige nichts: An deinem Account ändert sich dann nichts. Auf der Seite des Links kannst du ihn ungültig machen.",
			},
		}
	case existing:
		letter = mail.Letter{
			Subject:    fmt.Sprintf("Link %s to your account on Nacho", name),
			Greeting:   "Hello,",
			Paragraphs: []string{fmt.Sprintf("somebody signed in with %s and gave this email address, which has an account on Nacho already. If that was you, link the two; then you sign in with %s as well.", name, name)},
			Action:     &mail.Action{Label: fmt.Sprintf("Link %s", name), URL: link},
			Notes: []string{
				fmt.Sprintf("The link is valid for %d minutes and once. Open it in the browser you signed in with; in any other, you sign in to your account first.", minutes),
				"If that was not you, confirm nothing: then nothing changes about your account. On the page of the link you can make it invalid.",
			},
		}
	case german:
		letter = mail.Letter{
			Subject:    "Bestätige deine E-Mail-Adresse",
			Greeting:   "Hallo,",
			Paragraphs: []string{fmt.Sprintf("jemand möchte sich mit %s und dieser E-Mail-Adresse bei Nacho anmelden. Wenn du das warst, bestätige die Adresse; dann ist dein Account fertig.", name)},
			Action:     &mail.Action{Label: "Adresse bestätigen", URL: link},
			Notes: []string{
				fmt.Sprintf("Der Link gilt %d Minuten und nur einmal, und nur in dem Browser, in dem du dich angemeldet hast.", minutes),
				"Wenn du keinen Account anlegen wolltest, kannst du diese E-Mail ignorieren.",
			},
		}
	default:
		letter = mail.Letter{
			Subject:    "Confirm your email address",
			Greeting:   "Hello,",
			Paragraphs: []string{fmt.Sprintf("somebody wants to sign in to Nacho with %s and this email address. If that was you, confirm the address; then your account is ready.", name)},
			Action:     &mail.Action{Label: "Confirm the address", URL: link},
			Notes: []string{
				fmt.Sprintf("The link is valid for %d minutes and once, and only in the browser you signed in with.", minutes),
				"If you did not want to create an account, you can ignore this email.",
			},
		}
	}
	letter.Language = language
	return letter.Message("")
}
