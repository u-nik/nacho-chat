// Package worker runs the jobs of the queue in PostgreSQL (River). A job that follows from a change is
// inserted in the transaction of that change and defined next to it; periodic jobs are listed here.
package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/imports"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/web"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

const (
	sessionCleanupInterval = time.Hour
	sessionCleanupTimeout  = time.Minute
	// connectionCleanupBatch is how many connected applications one run removes at most.
	connectionCleanupBatch = 1000
)

// SessionCleanupArgs removes sessions that have run out, the codes of an app's sign-in that have run out, the links in
// emails that have, the browsers known to an account for longer than 90 days, and the connected applications nobody used
// or that reached their latest end. Nothing accepts them any more; the job keeps the tables small. Whoever joined a call
// with such a session is out of it with this at the latest (docs/specification.md 3.29).
type SessionCleanupArgs struct{}

func (SessionCleanupArgs) Kind() string { return "session_cleanup" }

func (SessionCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type sessionCleanupWorker struct {
	river.WorkerDefaults[SessionCleanupArgs]
	pool    *pgxpool.Pool
	queries *dbgen.Queries
	jobs    chat.Inserter
}

func (w *sessionCleanupWorker) Timeout(*river.Job[SessionCleanupArgs]) time.Duration {
	return sessionCleanupTimeout
}

func (w *sessionCleanupWorker) Work(ctx context.Context, _ *river.Job[SessionCleanupArgs]) error {
	var removed []uuid.UUID
	err := db.InTx(ctx, w.pool, func(tx pgx.Tx) error {
		var err error
		if removed, err = w.queries.WithTx(tx).DeleteExpiredSessions(ctx); err != nil {
			return err
		}
		return chat.LeaveCallsOfSessions(ctx, tx, w.jobs, removed)
	})
	if err != nil {
		return fmt.Errorf("delete expired sessions: %w", err)
	}
	if len(removed) > 0 {
		slog.InfoContext(ctx, "expired sessions removed", "count", len(removed))
	}
	// The codes of an app's sign-in that nobody exchanged (docs/specification.md 5.3).
	if _, err := w.queries.DeleteExpiredAppSignInCodes(ctx); err != nil {
		return fmt.Errorf("delete expired codes of the desktop sign-in: %w", err)
	}
	// Connected applications whose time is over, and their codes and tokens (docs/specification.md 3.30). What one run
	// leaves waits for the next: nothing accepts it any more.
	expired, err := w.queries.RemoveExpiredAppConnections(ctx, connectionCleanupBatch)
	if err != nil {
		return fmt.Errorf("remove expired connections: %w", err)
	}
	if expired > 0 {
		slog.InfoContext(ctx, "expired connected applications removed", "count", expired)
	}
	// The links in emails that nobody used in time, and what the captcha and the limit on emails no longer need.
	if _, err := w.queries.DeleteExpiredEmailLinks(ctx); err != nil {
		return fmt.Errorf("delete expired links in emails: %w", err)
	}
	if err := w.queries.DeleteExpiredSignInBrakes(ctx); err != nil {
		return fmt.Errorf("delete expired brakes of the sign-in: %w", err)
	}
	if err := w.queries.DeleteExpiredAccountBrowsers(ctx); err != nil {
		return fmt.Errorf("delete expired browsers of accounts: %w", err)
	}
	if err := w.queries.DeleteStaleEmailNotices(ctx); err != nil {
		return fmt.Errorf("delete stale notices to old addresses: %w", err)
	}
	return nil
}

// NewInserter builds a job client that only inserts. api queues with it what follows from a change.
func NewInserter(pool *pgxpool.Pool) (*river.Client[pgx.Tx], error) {
	return river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema:     db.JobSchema,
		Logger:     slog.Default(),
		Middleware: []rivertype.Middleware{&traceJobs{}},
	})
}

// Dependencies is what the jobs of the worker role work with.
type Dependencies struct {
	// Providers are the identity providers of the built-in sign-in: worker ends the sessions they follow at them, and
	// names them in the emails that link them.
	Providers *auth.Providers
	Box       *secret.Box
	Public    *urls.Public
	Mail      mail.Sender
	// Events sends what the jobs change to the browsers that show it: a file that is released, a preview
	// that is ready.
	Events tenant.Publisher
	Store  chat.Store
	// Archives is where the exports of imported workspaces lie, in the same object store.
	Archives imports.Store
	// Marks are the marks of deleted accounts in the object store, which outlive a rebuild of the database.
	Marks spaces.MarkStore
	// WebAssets are the files of the builds of the web client in the object store; the old ones go.
	WebAssets web.Bucket
	// Presence says who is at a browser: nobody there gets a push or an e-mail about what they see anyway.
	Presence chat.Presence
	// Push sends Web Push; switched off where the environment has no key for it.
	Push *push.Sender
	// Scanner checks uploaded files for malware; nil where the environment has no scanner.
	Scanner chat.Scanner
	// Sandbox makes the previews of the images whose header does not bound what decoding takes, in a
	// process of its own; nil, and such an image stays without a preview.
	Sandbox chat.Sandbox
	// DNS looks up the records that prove the domains of the spaces.
	DNS spaces.DomainProof
	// Installation says who may register, which the e-mail of an invitation tells.
	Installation installation.Settings
	// Previews calls the pages of links for their previews; nil where the installation has switched link
	// previews off.
	Previews chat.Fetcher
	// Integrations makes the calls of event subscriptions and of the web request steps of workflows; nil where the
	// installation has switched outbound integrations off, and then a call that waits is dropped or fails.
	Integrations spaces.EventCaller
	// Calls is the media server of calls, nil where the installation has none; CallPeople is how many people may be in
	// one call at once.
	Calls      chat.Media
	CallPeople int
	// Search is the search engine beside PostgreSQL, whose index the jobs write; nil where the installation has none.
	Search *searchengine.Engine
	// Metrics takes what the jobs count themselves, such as the runs of workflows that end here and the calls of
	// event subscriptions; nil where nobody reads it.
	Metrics prometheus.Registerer
}

const (
	// stopWait is how long a stopping pod lets its jobs run on before it cancels them, and cancelWait how long they then
	// have to end: enough to hear from the mail server what became of an email and to note it (mail.SMTP.Send,
	// queue.Lasting). River puts a cancelled job back, and another pod works it at once.
	stopWait   = 20 * time.Second
	cancelWait = 12 * time.Second
	// StopTime is how long Run takes to stop at most. A test holds the chart to it: the pod gets that long, and more
	// for closing its connections.
	StopTime = stopWait + cancelWait
)

const (
	// defaultWorkers is how many jobs of the queue for everything else a pod works at once.
	defaultWorkers = 8
	// maintenanceWorkers is how many jobs a pod works at once that clean up, purge and sweep (queue.Maintenance):
	// however long they take, the other jobs keep their slots.
	maintenanceWorkers = 2
	// imageWorkers is how many images a pod decodes at once (chat.QueueImages); of those whose header does
	// not bound the decoding, one at a time, in a process of its own (sandbox.Sandbox).
	imageWorkers = 2
	// scanWorkers is how many files a pod hands to clamd at once (chat.QueueScans): each holds a connection
	// and one of the threads of clamd for as long as the file takes.
	scanWorkers = 4
	// pushWorkers and digestWorkers are how many jobs of a pod wait for a push service or for the mail
	// server at once (push.Queue, chat.QueueDigests): a service that hangs fills its own queue and no other.
	pushWorkers   = 10
	digestWorkers = 4
	// previewWorkers is how many jobs of a pod fetch link previews at once (chat.QueuePreviews): each waits
	// for sites outside and decodes a picture of up to 40 MB.
	previewWorkers = 2
	// workflowWorkers is how many runs of workflows a pod executes at once (workflows.QueueRuns): a workflow
	// that is slow holds up no other jobs.
	workflowWorkers = 4
	// triggerWorkers is how many jobs a pod works at once that start workflows on what happened in a channel
	// (workflows.QueueTriggers): each is one short transaction.
	triggerWorkers = 4
	// buttonWorkers is how many jobs of buttons on messages a pod works at once (chat.QueueButtons): each is a short
	// transaction.
	buttonWorkers = 4
	// forwardWorkers is how many jobs of forwarded messages a pod works at once (chat.QueueForwards): each copies files
	// within the object store, or clears copies of a deleted message in short transactions.
	forwardWorkers = 4
	// webhookWorkers is how many calls of event subscriptions a pod makes at once (spaces.QueueWebhooks): each
	// waits at most five seconds for an address outside, and holds little memory. webhookWorkersPerSpace is how many of
	// them may be calls of one space: one whose addresses never answer leaves the others the rest.
	webhookWorkers         = 20
	webhookWorkersPerSpace = webhookWorkers / 4
	// requestWorkers is how many web request steps of workflows a pod calls at once (workflows.QueueRequests):
	// each waits at most five seconds for an address outside and holds little memory, as a call of an event
	// subscription does. A space makes at most 60 calls in its minute; since that minute is a fixed window, up to 120
	// can come one after another where two meet, and a system which never answers then holds all slots of one pod for
	// about 30 seconds. A slow system so holds up other calls, never a run without a call.
	requestWorkers = 20
	// callWorkers is how many jobs of calls a pod works at once (chat.QueueCalls): each asks the media server inside the
	// cluster once or a few times, and waits at most five seconds for it.
	callWorkers = 10
	// searchWorkers is how many jobs of a pod bring messages into the index of the search engine at once
	// (chat.QueueSearch): each reads them in one short transaction and then waits for the engine, which takes what
	// several of them bring with one request. The job that looks after the index takes one of the places for as long as it
	// builds one.
	searchWorkers = 10
	// importWorkers is how many jobs of imports a pod works at once (imports.Queue): an import writes for minutes or hours,
	// and what people wait for goes first. Several imports take turns.
	importWorkers = 1
	// signInWorkers is how many emails of the sign-in a pod sends at once (auth.QueueSignIn).
	signInWorkers = 4
)

// queues is every queue a pod of the worker role works, with how many of its jobs run at once.
func queues() map[string]river.QueueConfig {
	return map[string]river.QueueConfig{
		river.QueueDefault:      {MaxWorkers: defaultWorkers},
		queue.Maintenance:       {MaxWorkers: maintenanceWorkers},
		chat.QueueImages:        {MaxWorkers: imageWorkers},
		chat.QueueScans:         {MaxWorkers: scanWorkers},
		chat.QueueDigests:       {MaxWorkers: digestWorkers},
		push.Queue:              {MaxWorkers: pushWorkers},
		chat.QueuePreviews:      {MaxWorkers: previewWorkers},
		workflows.QueueRuns:     {MaxWorkers: workflowWorkers},
		workflows.QueueTriggers: {MaxWorkers: triggerWorkers},
		chat.QueueButtons:       {MaxWorkers: buttonWorkers},
		chat.QueueForwards:      {MaxWorkers: forwardWorkers},
		workflows.QueueRequests: {MaxWorkers: requestWorkers},
		spaces.QueueWebhooks:    {MaxWorkers: webhookWorkers},
		chat.QueueCalls:         {MaxWorkers: callWorkers},
		auth.QueueSignIn:        {MaxWorkers: signInWorkers},
		imports.Queue:           {MaxWorkers: importWorkers},
		chat.QueueSearch:        {MaxWorkers: searchWorkers},
	}
}

// waitingOutside names the queues whose jobs spend their time without a connection to the database: they wait for an
// address outside, the object store, the scanner, the media server, the search engine or the mail server, or compute,
// and come to the database for a few short transactions. The jobs of every other queue work in the database all along.
func waitingOutside() []string {
	return []string{
		chat.QueueImages, chat.QueueScans, chat.QueueDigests, push.Queue, chat.QueuePreviews, chat.QueueForwards,
		workflows.QueueRequests, spaces.QueueWebhooks, chat.QueueCalls, auth.QueueSignIn, chat.QueueSearch,
	}
}

const (
	// outsideShare is how many jobs of a queue in waitingOutside get by with one connection.
	outsideShare = 10
	// queueConnections is what the job queue itself uses next to the jobs, to fetch and to finish them.
	queueConnections = 2
)

// PoolSize is how many connections the pool of a pod of the worker role needs for its queues together: one for every
// job that works in the database, one for every ten that mostly wait elsewhere, and two for the job queue itself. The
// connection it listens on is not in it: the queue takes that out of the pool for good (docs/specification.md 5.9).
func PoolSize() int32 {
	size, outside := queueConnections, waitingOutside()
	for name, config := range queues() {
		if slices.Contains(outside, name) {
			size += (config.MaxWorkers + outsideShare - 1) / outsideShare
			continue
		}
		size += config.MaxWorkers
	}
	return int32(size)
}

// periodic queues a job at a fixed interval. Several worker pods and restarts must not queue the same run
// twice, hence the uniqueness within the interval.
func periodic(interval time.Duration, args river.JobArgs) *river.PeriodicJob {
	return river.NewPeriodicJob(
		river.PeriodicInterval(interval),
		func() (river.JobArgs, *river.InsertOpts) {
			return args, &river.InsertOpts{UniqueOpts: river.UniqueOpts{ByPeriod: interval}}
		},
		&river.PeriodicJobOpts{RunOnStart: true},
	)
}

// Client works the jobs of the worker role.
type Client struct {
	river   *river.Client[pgx.Tx]
	watched *watchJobs
	// stopTime is how long Run waits for the jobs to end.
	stopTime time.Duration
	// watch keeps an eye on the search engine while the jobs run; nil without one.
	watch func(ctx context.Context)
}

// NewClient builds the job client of the worker role.
func NewClient(pool *pgxpool.Pool, deps Dependencies) (*Client, error) {
	set, err := jobsOf(pool, deps)
	if err != nil {
		return nil, err
	}
	client, err := newClient(pool, set, stopWait, cancelWait, []*river.PeriodicJob{
		periodic(sessionCleanupInterval, SessionCleanupArgs{}),
		periodic(spaces.PurgeInterval, spaces.PurgeArgs{}),
		periodic(spaces.InvitationCleanupInterval, spaces.InvitationCleanupArgs{}),
		periodic(spaces.EmojiCleanupInterval, spaces.EmojiCleanupArgs{}),
		periodic(spaces.GuestExpiryInterval, spaces.GuestExpiryArgs{}),
		periodic(spaces.DomainCheckInterval, spaces.DomainCheckArgs{}),
		periodic(spaces.CommandResponseCleanupInterval, spaces.CommandResponseCleanupArgs{}),
		periodic(spaces.DeletionRedoInterval, spaces.DeletionRedoArgs{}),
		periodic(chat.FileCleanupInterval, chat.FileCleanupArgs{}),
		periodic(chat.SearchSweepInterval, chat.SearchSweepArgs{}),
		periodic(chat.ReactionKeysInterval, chat.ReactionKeysArgs{}),
		periodic(chat.ForwardsSweepInterval, chat.ForwardsSweepArgs{}),
		periodic(chat.RetentionInterval, chat.RetentionArgs{}),
		periodic(chat.NotificationCleanupInterval, chat.NotificationCleanupArgs{}),
		periodic(web.AssetCleanupInterval, web.AssetCleanupArgs{}),
		periodic(workflows.RunCleanupInterval, workflows.RunCleanupArgs{}),
		periodic(imports.CleanupInterval, imports.CleanupArgs{}),
		// Also without a search engine: it then notes that nobody writes an index any more.
		river.NewPeriodicJob(river.PeriodicInterval(chat.SearchEngineInterval),
			// At most one that has not ended, so its own options say (SearchEngineArgs.InsertOpts).
			func() (river.JobArgs, *river.InsertOpts) { return chat.SearchEngineArgs{}, nil },
			&river.PeriodicJobOpts{RunOnStart: true}),
	})
	if err != nil {
		return nil, err
	}
	if deps.Search != nil {
		client.watch = func(ctx context.Context) { chat.WatchSearchEngine(ctx, pool, deps.Search) }
	}
	return client, nil
}

// newClient builds a client that works the jobs of set. Once it stops, they run on for wait; whatever runs then is
// cancelled and has another cancelled to end.
func newClient(pool *pgxpool.Pool, set *jobSet, wait, cancelled time.Duration, schedule []*river.PeriodicJob) (*Client, error) {
	watched := &watchJobs{}
	client, err := river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema:               db.JobSchema,
		Logger:               slog.Default(),
		Middleware:           []rivertype.Middleware{&traceJobs{}, watched},
		Queues:               queues(),
		Workers:              set.workers,
		PeriodicJobs:         schedule,
		SoftStopTimeout:      wait,
		RescueStuckJobsAfter: rescueAfter,
	})
	if err != nil {
		return nil, err
	}
	return &Client{river: client, watched: watched, stopTime: wait + cancelled}, nil
}

// jobsOf returns every kind of job of the worker role with what works it.
func jobsOf(pool *pgxpool.Pool, deps Dependencies) (*jobSet, error) {
	tenants := tenant.New(pool, deps.Events)
	// What a job queues in turn goes through a client that only inserts, as in api.
	jobs, err := NewInserter(pool)
	if err != nil {
		return nil, err
	}
	chatService := chat.NewService(tenants, jobs, deps.Public, deps.Store)
	if deps.Previews != nil {
		chatService.LinkPreviews(deps.Previews)
	}
	if deps.Calls != nil {
		chatService.UseMedia(deps.Calls, deps.CallPeople)
	}
	if deps.Search != nil {
		chatService.UseSearchEngine(deps.Search)
	}
	spacesService := spaces.NewService(tenants, jobs, deps.Box, deps.Public, chatService, deps.Installation)
	spacesService.Domains(deps.DNS, nil)
	// What a job changes in a conversation, such as a scheduled message that goes out or a step of a workflow,
	// reaches the bots that subscribed to it, as what api changes does (docs/specification.md 3.26).
	spacesService.EventSubscriptions(deps.Integrations, deps.Integrations != nil)
	tenants.Subscribe(spacesService)
	workflowService := workflows.NewService(tenants, jobs, chatService, deps.Public)
	// So does the start of the workflows a job's change starts, such as a scheduled message with a keyword
	// (docs/specification.md 3.25).
	tenants.Subscribe(workflowService)
	// The web request steps of workflows call through the same client as the event subscriptions.
	var requests workflows.Caller
	if deps.Integrations != nil {
		requests = deps.Integrations
	}
	workflowService.WebRequests(requests, deps.Box, deps.Integrations != nil)
	calls, callWaits := spaces.NewEventDeliveryMetric(), spaces.NewEventDeliveryWaitMetric()
	if deps.Metrics != nil {
		deps.Metrics.MustRegister(workflowService, calls, callWaits)
	}
	set := newJobSet()
	if err := add(set, &sessionCleanupWorker{pool: pool, queries: dbgen.New(pool), jobs: jobs}); err != nil {
		return nil, err
	}
	if err := add(set, auth.NewProviderLogoutWorker(deps.Box).WithProviders(deps.Providers)); err != nil {
		return nil, err
	}
	// The emails of the built-in sign-in (docs/specification.md 5.3).
	if err := add(set, auth.NewSignInMailWorker(pool, deps.Public, deps.Mail).WithProviderNames(providerNames(deps.Providers))); err != nil {
		return nil, err
	}
	if err := add(set, auth.NewSignInNoticeWorker(pool, deps.Public, deps.Mail)); err != nil {
		return nil, err
	}
	if err := add(set, auth.NewEmailNoticeWorker(pool, deps.Public, deps.Mail)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewInvitationEmailWorker(tenants, deps.Box, deps.Public, deps.Mail, deps.Installation.Registration)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewOwnerNoticeWorker(tenants, deps.Public, deps.Mail)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewPurgeWorker(tenants, jobs)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewRemovalWorker(tenants, jobs)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewInvitationCleanupWorker(tenants)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewEmojiCleanupWorker(tenants)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewGuestExpiryWorker(tenants, chatService)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewCustomStatusEndWorker(tenants)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewDomainCheckWorker(spacesService)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewCommandResponseCleanupWorker(tenants)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewRestoreNotifyWorker(tenants)); err != nil {
		return nil, err
	}
	// Also where outbound integrations are switched off: a call queued before is dropped.
	if err := add(set, spaces.NewEventDeliveryWorker(spacesService, webhookWorkersPerSpace, calls, callWaits)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewEventSubscriptionNoticeWorker(spacesService)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewAccountDeleteWorker(tenants, spacesService, deps.Marks)); err != nil {
		return nil, err
	}
	if err := add(set, spaces.NewDeletionRedoWorker(tenants, spacesService, deps.Marks)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewPurgeWorker(tenants, jobs)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewFileScanWorker(chatService, deps.Scanner)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewFileThumbnailWorker(chatService, deps.Sandbox)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewFileCleanupWorker(chatService)); err != nil {
		return nil, err
	}
	// Also where previews are switched off: a job queued before marks its links as without a preview.
	if err := add(set, chat.NewLinkPreviewWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewSpaceFilesPurgeWorker(deps.Store)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewScheduledSendWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewSearchIndexWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewSearchSweepWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewSeenForgetWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewSearchWriteWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewSearchEngineWorker(chatService)); err != nil {
		return nil, err
	}
	// Shared channels: each job reads one space and writes the other (docs/specification.md 5.14).
	for _, register := range []func() error{
		func() error { return add(set, chat.NewSharedStartWorker(chatService)) },
		func() error { return add(set, chat.NewSharedEndWorker(chatService)) },
		func() error { return add(set, chat.NewSharedMembersWorker(chatService)) },
		func() error { return add(set, chat.NewSharedMemberShownWorker(chatService)) },
		func() error { return add(set, chat.NewSharedMessageWorker(chatService)) },
		func() error { return add(set, chat.NewSharedDirectWorker(chatService)) },
		func() error { return add(set, chat.NewSharedRelinkWorker(chatService)) },
		func() error { return add(set, chat.NewSharedLeaveWorker(chatService)) },
		func() error { return add(set, chat.NewSharedForgetWorker(chatService)) },
		func() error { return add(set, chat.NewSharedReturnWorker(chatService)) },
	} {
		if err := register(); err != nil {
			return nil, err
		}
	}
	if err := add(set, chat.NewReactionKeysWorker(chatService)); err != nil {
		return nil, err
	}
	// Buttons on messages (docs/specification.md 3.7): they expire at their time, and close when nothing waits.
	if err := add(set, chat.NewActionsExpireWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewActionsCloseWorker(chatService)); err != nil {
		return nil, err
	}
	// Messages that delete themselves (docs/specification.md 3.7): their text goes at its end.
	if err := add(set, chat.NewSelfDeletingEndWorker(chatService)); err != nil {
		return nil, err
	}
	// Forwarded messages (docs/specification.md 3.32): their files are copied, and they go with their originals.
	if err := add(set, chat.NewForwardFilesWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewForwardsClearWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewForwardsSweepWorker(chatService)); err != nil {
		return nil, err
	}
	// The import of a Slack workspace (docs/specification.md 3.34).
	importService := imports.NewService(tenants, jobs, deps.Archives, chatService)
	if err := add(set, imports.NewStepWorker(importService, deps.Scanner)); err != nil {
		return nil, err
	}
	if err := add(set, imports.NewReportWorker(importService, deps.Public, deps.Mail)); err != nil {
		return nil, err
	}
	if err := add(set, imports.NewCleanupWorker(importService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewRetentionWorker(chatService)); err != nil {
		return nil, err
	}
	expiry := chat.NewSpaceRetentionWorker(chatService)
	if err := add(set, expiry); err != nil {
		return nil, err
	}
	if deps.Metrics != nil {
		deps.Metrics.MustRegister(expiry)
	}
	notify := chat.NewNotifyWorker(chatService, deps.Presence, deps.Push.Enabled())
	if err := add(set, notify); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewNotifyNamedWorker(notify)); err != nil {
		return nil, err
	}
	// Reminders of saved messages (docs/specification.md 3.31).
	if err := add(set, chat.NewSavedReminderWorker(notify)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewDigestWorker(chatService, deps.Presence, deps.Mail)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewNotificationCleanupWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewCallCheckWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewCallLeaveWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewCallCloseWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, chat.NewLeftChannelCleanupWorker(chatService)); err != nil {
		return nil, err
	}
	if err := add(set, push.NewWakeWorker(dbgen.New(pool), deps.Push)); err != nil {
		return nil, err
	}
	if err := add(set, web.NewAssetCleanupWorker(deps.WebAssets)); err != nil {
		return nil, err
	}
	if err := add(set, workflows.NewRunWorker(workflowService)); err != nil {
		return nil, err
	}
	if err := add(set, workflows.NewEventWorker(workflowService)); err != nil {
		return nil, err
	}
	if err := add(set, workflows.NewScheduleWorker(workflowService)); err != nil {
		return nil, err
	}
	if err := add(set, workflows.NewRunCleanupWorker(workflowService)); err != nil {
		return nil, err
	}
	// What became of buttons a run waits for; internal/chat queues it and knows nothing of runs.
	if err := add(set, workflows.NewActionsSettledWorker(workflowService)); err != nil {
		return nil, err
	}
	// The calls of web request steps, in a queue of their own.
	if err := add(set, workflows.NewRequestWorker(workflowService)); err != nil {
		return nil, err
	}
	return set, nil
}

// Run works jobs until ctx ends. Then it takes no more, lets the running ones go on for a while and cancels the rest;
// River puts those back, and another pod works them at once (docs/specification.md 5.9).
func Run(ctx context.Context, client *Client) error {
	// The client must outlive ctx: cancelling its start context would cancel running jobs.
	if err := client.river.Start(context.WithoutCancel(ctx)); err != nil {
		return fmt.Errorf("start job client: %w", err)
	}
	if client.watch != nil {
		go client.watch(ctx)
	}
	<-ctx.Done()
	stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), client.stopTime)
	defer cancel()
	err := client.river.Stop(stopCtx)
	if errors.Is(err, context.DeadlineExceeded) {
		// They do not listen to their context. The pod ends all the same; what is left of them stands as running until
		// the queue takes it up again (jobKind.rescuedAfter).
		slog.WarnContext(ctx, "the pod ends without the jobs that still run; they are taken up again later",
			"kinds", client.watched.kinds())
		return nil
	}
	if err != nil {
		return fmt.Errorf("stop job client: %w", err)
	}
	return nil
}

// providerNames are the names of the providers of the built-in sign-in by their IDs.
func providerNames(providers *auth.Providers) map[string]string {
	names := map[string]string{}
	for _, provider := range providers.List() {
		names[provider.ID] = provider.Name
	}
	return names
}
