package chat

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// notifyPage is how many members one transaction tells about a message, notifyPages how many such
	// pages one message gets: an announcement to a channel of more than 10,000 reaches the first 10,000,
	// and before them everybody it names. notifyNamedPages bounds the pages of those it names, by name and
	// through its groups: a page of them holds at least MaxMentionsPerMessage members.
	notifyPage       = 500
	notifyPages      = 20
	notifyNamedPages = (MaxMentionsPerMessage+MaxGroupMentionsPerMessage*MaxMembersPerGroup)/MaxMentionsPerMessage + 1
	// presenceLookups is how many members the job asks the presence store about at once.
	presenceLookups = 8
	notifyTimeout   = 2 * time.Minute

	// QueueDigests is the queue of the jobs that send the e-mail about what is unread. They wait for the
	// mail server: one that hangs must not keep the other jobs of the application from running.
	QueueDigests = "digests"
	// DigestDelay is how long something stays unread before an e-mail says so (docs/specification.md 3.14).
	DigestDelay   = 15 * time.Minute
	digestTimeout = time.Minute
	// digestClaim is how long what one job has marked for its e-mail stays its own. A run ends within
	// digestTimeout; after several times that, the job is not between reading and sending any more, and
	// another one of the same member may take over what it left: after its last attempt, say.
	digestClaim = 10 * digestTimeout
	// digestLines is how many conversations the e-mail lists; a line more says that there are others.
	digestLines = 20

	// NotificationCleanupInterval is how often old notifications are removed, NotificationRetention how
	// long one is kept: by then it has been read or will not be.
	NotificationCleanupInterval = 24 * time.Hour
	NotificationRetention       = 30 * 24 * time.Hour
	notificationCleanupBatch    = 5000
	notificationCleanupRounds   = 200
	notificationCleanupTimeout  = 5 * time.Minute
	// notificationCleanupPause is after how long the job goes on when one run did not remove all.
	notificationCleanupPause = time.Minute

	// presenceWarnings is how often at most a job says that the presence store does not answer.
	presenceWarnings = time.Minute
)

// Presence says whether a member is at a browser (realtime.PresenceReader).
type Presence interface {
	Status(ctx context.Context, spaceID, memberID uuid.UUID) (openapi.PresenceStatus, error)
}

// NotifyArgs works out whom a message concerns and tells them. api inserts the job in the transaction
// that stores the message, so that a busy channel does not pay for its notifications while it sends.
type NotifyArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
}

func (NotifyArgs) Kind() string { return "message_notify" }

func (NotifyArgs) InsertOpts() river.InsertOpts {
	// A notification that comes a day late is worse than none: after about an hour the job gives up.
	return river.InsertOpts{MaxAttempts: 8}
}

// NotifyNamedArgs tells the members an edit names anew about the message, where it is unread for them,
// and nobody else: an edit notifies nobody anew otherwise, not even through an added <@channel> or
// <@here> (docs/specification.md 3.14). api inserts the job in the transaction of the edit. It is a kind of
// its own and not a field of NotifyArgs: a worker of the previous release would read such a field as a
// whole run and notify everybody an added <@channel> reaches. This kind it does not know: River logs it as
// unhandled and counts a failed attempt, and the job comes again after the usual pause until a worker of
// this release takes it. During a rollout such a notification comes a few minutes late; it is lost only if
// workers of the previous release take all eight attempts, which spread over about 78 minutes.
type NotifyNamedArgs struct {
	SpaceID   uuid.UUID   `json:"spaceId"`
	MessageID uuid.UUID   `json:"messageId"`
	MemberIDs []uuid.UUID `json:"memberIds"`
}

func (NotifyNamedArgs) Kind() string { return "message_notify_named" }

func (NotifyNamedArgs) InsertOpts() river.InsertOpts {
	return NotifyArgs{}.InsertOpts()
}

// notifyRun is what a run of either job tells about.
type notifyRun struct {
	spaceID   uuid.UUID
	messageID uuid.UUID
	// only, if set, restricts the run to these of the members the message names, and to those who have not
	// read it: the run after an edit.
	only []uuid.UUID
	// followers makes the run tell those who follow the thread of a reply that was also sent to its conversation. It
	// comes last: whom the reply concerns in the conversation has been told by then, and is told once.
	followers bool
}

// skips reports whether the run leaves out a member it read, whose read state is readSeq.
func (r notifyRun) skips(memberID uuid.UUID, readSeq, seq int64) bool {
	return r.only != nil && (!slices.Contains(r.only, memberID) || readSeq >= seq)
}

// candidate is a member a message may concern, with what decides whether and how they hear of it.
type candidate struct {
	memberID  uuid.UUID
	accountID uuid.UUID
	// push: the account wants Web Push and a browser of it has signed up. email: it wants e-mails.
	push  bool
	email bool
	// quietUntil is until when the account is quiet, nil if it is not (internal/quiet): until then nothing beyond the
	// counters says that there is something.
	quietUntil *time.Time
	// all: the member wants to hear of every message of the conversation. named: the message names them,
	// or a group it mentions did when it was sent.
	all   bool
	named bool
	// follows: the member follows the thread of the reply the job tells about. Whom a reply mentions through a
	// group, or who listens for a word it says, does not have to (docs/specification.md 3.14).
	follows bool
	// keyword is the word the member listens for that the message says, as they typed it; empty if it says none.
	keyword string
	// readSeq is up to where the member has read where the message counts for them.
	readSeq int64
	// status is where the member is; offline also for a member nobody asked about.
	status openapi.PresenceStatus
}

// posted is what the job knows about the message it tells about.
type posted struct {
	message dbgen.Message
	direct  bool
	// rootID and seq are where those the run tells have it unread (placeOf): in the thread of rootID, or without one in
	// the conversation.
	rootID *uuid.UUID
	seq    int64
	// everyone: the message addresses the whole conversation. connectedOnly: with <@here> alone, which
	// means those who are connected right now.
	everyone      bool
	connectedOnly bool
}

// reason returns why the message concerns the member, false if it does not.
func (p posted) reason(c candidate) (string, bool) {
	switch {
	case c.named:
		return noteMention, true
	case p.rootID != nil && c.follows:
		return noteThread, true
	case p.everyone && (!p.connectedOnly || c.status != openapi.Offline):
		return noteMention, true
	case c.all && p.direct:
		// Before the keyword: a direct message counts on the icon, which one that only says a word does not.
		return noteDirect, true
	case c.keyword != "":
		return noteKeyword, true
	case c.all:
		return noteMessage, true
	}
	return "", false
}

// asks reports whether the job needs to know where the member is: to decide about <@here>, and before it
// sends a push or notes an e-mail.
func (p posted) asks(c candidate) bool {
	return c.push || c.email || (p.connectedOnly && !c.named)
}

type NotifyWorker struct {
	river.WorkerDefaults[NotifyArgs]
	service  *Service
	presence Presence
	// push says whether this environment sends Web Push.
	push bool
	// pageSize is notifyPage; a test makes it small.
	pageSize int32
	warned   ops.Seldom
}

func NewNotifyWorker(service *Service, presence Presence, pushEnabled bool) *NotifyWorker {
	return &NotifyWorker{service: service, presence: presence, push: pushEnabled, pageSize: notifyPage}
}

// WithPageSize makes the worker tell that many members per transaction; for tests of what happens between
// two pages.
func (w *NotifyWorker) WithPageSize(size int32) *NotifyWorker {
	w.pageSize = size
	return w
}

func (w *NotifyWorker) Timeout(*river.Job[NotifyArgs]) time.Duration {
	return notifyTimeout
}

// candidatePage is one page of members a message may concern.
type candidatePage struct {
	about posted
	found []candidate
	// last is the member the next page starts after; full says that there may be one.
	last uuid.UUID
	full bool
}

// candidates reads a page of members the message may concern, those after the member after. namedOnly
// reads those it names, who come first; the pages after that leave them out. It returns nothing once the
// message, its conversation or the space is gone.
func (w *NotifyWorker) candidates(ctx context.Context, run notifyRun, after uuid.UUID, namedOnly bool) (candidatePage, error) {
	var read candidatePage
	now := w.service.now()
	err := w.service.tenants.InSpaceAsSystem(ctx, run.spaceID, func(scope *tenant.Scope) error {
		read = candidatePage{}
		if scope.Space.DeletedAt != nil {
			return nil
		}
		message, err := scope.Queries.GetMessageByID(ctx, dbgen.GetMessageByIDParams{SpaceID: run.spaceID, ID: run.messageID})
		if isNoRows(err) || (err == nil && message.DeletedAt != nil) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		conversation, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: run.spaceID, ID: message.ConversationID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load conversation: %w", err)
		}
		read.about = posted{message: message, direct: !isChannel(conversation)}
		read.about.rootID, read.about.seq = placeOf(message)
		if run.followers {
			read.about.rootID, read.about.seq = message.ThreadRootID, message.Seq
		}
		// A self-deleting message notifies whom it names; its words notify nobody (keywordCandidates).
		text, err := textToTell(ctx, scope, message)
		if err != nil {
			return err
		}
		named := mentionsIn(text)
		if namedOnly && !named.named() {
			return nil
		}
		// Whom a message names by name fits on one page, whatever its size; its groups may take more.
		limit := w.pageSize
		if namedOnly {
			limit = max(limit, MaxMentionsPerMessage)
		}
		// Who listens for a word of the message comes from a query of its own, which starts from the words: the page is
		// what both found.
		var rows, listeners []candidate
		if !namedOnly && !run.followers {
			if listeners, err = keywordCandidates(ctx, scope, read.about, now, after, limit); err != nil {
				return err
			}
		}
		if read.about.rootID != nil {
			// An answer concerns those who follow its thread, and whom it names: they follow it by now
			// (3.8). <@channel> and <@here> reach no further, nor does the level "all": answers do not count
			// at the channel, and only who follows a thread has a read state there (docs/specification.md 3.14).
			// One that was also sent to the conversation counts there, and has concerned the others there before.
			followers, err := scope.Queries.ListThreadNotificationCandidates(ctx, dbgen.ListThreadNotificationCandidatesParams{
				MessageID: message.ID, SpaceID: run.spaceID, RootID: *read.about.rootID,
				ConversationID: message.ConversationID, AuthorID: message.AuthorID, AfterID: after,
				NamedOnly: namedOnly, MaxRows: limit,
			})
			if err != nil {
				return fmt.Errorf("list followers to notify: %w", err)
			}
			for _, row := range followers {
				rows = append(rows, candidate{
					memberID: row.MemberID, accountID: row.AccountID, push: row.NotifyPush && row.HasPush,
					email: row.NotifyEmail, quietUntil: row.Quiet.At(now, row.TimeZone).Until, named: row.Named,
					follows: row.Follows, readSeq: row.LastReadSeq, status: openapi.Offline,
				})
			}
		} else {
			read.about.everyone = named.everyone
			read.about.connectedOnly = named.everyone && !strings.Contains(text, channelWide)
			members, err := scope.Queries.ListNotificationCandidates(ctx, dbgen.ListNotificationCandidatesParams{
				MessageID: message.ID, SpaceID: run.spaceID, ConversationID: message.ConversationID,
				AuthorID: message.AuthorID, AfterID: after, Everyone: named.everyone, NamedOnly: namedOnly, MaxRows: limit,
			})
			if err != nil {
				return fmt.Errorf("list members to notify: %w", err)
			}
			for _, row := range members {
				rows = append(rows, candidate{
					memberID: row.MemberID, accountID: row.AccountID, push: row.NotifyPush && row.HasPush,
					email: row.NotifyEmail, quietUntil: row.Quiet.At(now, row.TimeZone).Until,
					all: row.Level == string(openapi.All), named: row.Named, readSeq: row.LastReadSeq, status: openapi.Offline,
				})
			}
		}
		rows, read.full = joinPages(rows, listeners, int(limit))
		for _, member := range rows {
			read.last = member.memberID
			if run.skips(member.memberID, member.readSeq, read.about.seq) {
				continue
			}
			if namedOnly || !member.named {
				read.found = append(read.found, member)
			}
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return candidatePage{}, nil
	}
	return read, err
}

// keywordCandidates reads a page of members who listen for a word the message says, those after the member after.
func keywordCandidates(ctx context.Context, scope *tenant.Scope, about posted, now time.Time, after uuid.UUID, limit int32) ([]candidate, error) {
	phrases := phrasesIn(about.message.Body, scope.Space.Formulas)
	if len(phrases) == 0 {
		return nil, nil
	}
	rows, err := scope.Queries.ListKeywordCandidates(ctx, dbgen.ListKeywordCandidatesParams{
		SpaceID: about.message.SpaceID, ConversationID: about.message.ConversationID, MessageID: about.message.ID,
		AuthorID: about.message.AuthorID, RootID: about.rootID, Phrases: phrases, AfterID: after, MaxRows: limit,
	})
	if err != nil {
		return nil, fmt.Errorf("list members listening for a word: %w", err)
	}
	found := make([]candidate, 0, len(rows))
	for _, row := range rows {
		found = append(found, candidate{
			memberID: row.MemberID, accountID: row.AccountID, push: row.NotifyPush && row.HasPush,
			email: row.NotifyEmail, quietUntil: row.Quiet.At(now, row.TimeZone).Until,
			// The level "all" does not reach into threads.
			all: about.rootID == nil && row.Level == string(openapi.All), named: row.Named, follows: row.Follows,
			keyword: row.Keyword, readSeq: row.LastReadSeq, status: openapi.Offline,
		})
	}
	return found, nil
}

// joinPages makes one page of what two queries found, each at most limit members in the order of their IDs; a member
// both found is one candidate. A query that found limit of them may have left out more behind its last, so the page
// ends there, and it holds no more than limit itself. full says that there may be another page.
func joinPages(concerned, listeners []candidate, limit int) (page []candidate, full bool) {
	if len(listeners) == 0 {
		return concerned, len(concerned) == limit
	}
	var ends []uuid.UUID
	for _, found := range [][]candidate{concerned, listeners} {
		if len(found) == limit {
			ends = append(ends, found[limit-1].memberID)
		}
	}
	page = slices.Concat(concerned, listeners)
	slices.SortStableFunc(page, func(a, b candidate) int { return compareIDs(a.memberID, b.memberID) })
	joined := page[:0]
	for _, member := range page {
		if last := len(joined) - 1; last >= 0 && joined[last].memberID == member.memberID {
			joined[last].keyword = member.keyword
			continue
		}
		if slices.ContainsFunc(ends, func(end uuid.UUID) bool { return compareIDs(member.memberID, end) > 0 }) {
			break
		}
		joined = append(joined, member)
	}
	if len(joined) > limit {
		return joined[:limit], true
	}
	return joined, len(ends) > 0
}

// locate asks where the members are that the job needs to know it of. A store that does not answer leaves
// them offline: they rather hear of a message twice than not at all.
func (w *NotifyWorker) locate(ctx context.Context, spaceID uuid.UUID, about posted, found []candidate) {
	var group errgroup.Group
	group.SetLimit(presenceLookups)
	failed := make([]error, len(found))
	for i := range found {
		if !about.asks(found[i]) {
			continue
		}
		group.Go(func() error {
			status, err := w.presence.Status(ctx, spaceID, found[i].memberID)
			failed[i] = err
			if err == nil {
				found[i].status = status
			}
			return nil
		})
	}
	// The functions report their failure through failed; Wait has nothing to return.
	_ = group.Wait()
	// One line for the store, not one per member, and while it is down not one per job: the reader counts
	// each failure (nacho_presence_read_failures_total).
	for _, err := range failed {
		if err != nil {
			if w.warned.Due(time.Now(), presenceWarnings) {
				slog.WarnContext(ctx, "presence of members to notify is unknown; they count as offline", "spaceId", spaceID, "error", err)
			}
			return
		}
	}
}

// told is a member the message concerns, and through which channels beyond the open application.
type told struct {
	candidate
	kind string
	// mail: the member wants e-mails and is not at a browser, or the account is quiet: then even an open browser said
	// nothing, and the e-mail waits for the end of the quiet time. wake: the member is not connected at all, and a browser
	// of theirs has signed up for Web Push; never while the account is quiet, and nothing is caught up after that.
	mail bool
	wake bool
	// notFollowing: a reply concerns the member, who does not follow its thread; the notification stays
	// unread until they read the thread.
	notFollowing bool
}

func compareIDs(a, b uuid.UUID) int {
	return bytes.Compare(a[:], b[:])
}

// tell notes for each member that the message concerns them and, for those it did not know of yet, lets
// their browsers hear of it and queues what reaches them elsewhere. Running it again adds nothing. The
// transaction is short and takes its locks in a fixed order, the one of whoever sends into the
// conversation and of every other run of this job: between them, one waits for the other, never both.
// That holds for the transactions of the application; what the job client does to its rows on its own
// (the scheduler, the completer) is its business and short.
func (w *NotifyWorker) tell(ctx context.Context, spaceID uuid.UUID, about posted, members []told) error {
	notifications := dbgen.AddNotificationsParams{
		SpaceID: spaceID, MessageID: about.message.ID, ConversationID: about.message.ConversationID,
		ThreadRootID: about.rootID, Seq: about.seq,
	}
	byMember := make(map[uuid.UUID]told, len(members))
	for _, member := range members {
		notifications.MemberIds = append(notifications.MemberIds, member.memberID)
		notifications.Kinds = append(notifications.Kinds, member.kind)
		notifications.MailPending = append(notifications.MailPending, member.mail)
		notifications.NotFollowing = append(notifications.NotFollowing, member.notFollowing)
		keyword := ""
		if member.kind == noteKeyword {
			keyword = member.keyword
		}
		notifications.Keywords = append(notifications.Keywords, keyword)
		byMember[member.memberID] = member
	}
	s := w.service
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		if scope.Space.DeletedAt != nil {
			return nil
		}
		// The conversation, then the message, as every transaction locks them: the rows below refer to
		// both. Who deletes the message meanwhile waits and takes its notifications along; a message
		// deleted since the members were read gets none.
		_, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: spaceID, ID: about.message.ConversationID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("hold conversation: %w", err)
		}
		held, err := scope.Queries.HoldMessage(ctx, dbgen.HoldMessageParams{
			SpaceID: spaceID, ConversationID: about.message.ConversationID, ID: about.message.ID,
		})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("hold message: %w", err)
		}
		if held.Body != about.message.Body {
			return errEditedMeanwhile
		}
		var mailed, woken []uuid.UUID
		// Whoever left the conversation or muted it since they were read is not among added.
		added, err := scope.Queries.AddNotifications(ctx, notifications)
		if err != nil {
			return fmt.Errorf("store notifications: %w", err)
		}
		for _, memberID := range added {
			member := byMember[memberID]
			// The event names the message and nothing of it: a browser that shows a notification asks for it.
			scope.Emit(events.ToMember(spaceID, memberID), openapi.NotificationEvent{
				Type: openapi.NotificationCreated, SpaceId: spaceID, ConversationId: about.message.ConversationID,
				MessageId: about.message.ID, Kind: openapi.NotificationKind(member.kind),
			})
			if member.mail {
				mailed = append(mailed, memberID)
			}
			if member.wake {
				woken = append(woken, member.accountID)
			}
		}
		// All jobs in a few statements (one for the e-mails, one or two for the pushes) and in a fixed
		// order: inserting a unique job locks the one that stands for it already, and each insert of its own
		// would hold the locks above for as many round trips.
		if len(mailed) > 0 {
			slices.SortFunc(mailed, compareIDs)
			soon := s.now().Add(DigestDelay)
			digests := make([]river.InsertManyParams, len(mailed))
			for i, memberID := range mailed {
				due := soon
				if until := byMember[memberID].quietUntil; until != nil && until.After(soon) {
					due = *until
				}
				digests[i] = river.InsertManyParams{
					Args: DigestArgs{SpaceID: spaceID, MemberID: memberID}, InsertOpts: &river.InsertOpts{ScheduledAt: due},
				}
			}
			if _, err := s.jobs.InsertManyTx(ctx, scope.Tx, digests); err != nil {
				return fmt.Errorf("queue e-mails about unread messages: %w", err)
			}
		}
		return push.Wake(ctx, s.jobs, scope.Tx, woken)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// errEditedMeanwhile: the message was edited after its members were read and before they were told. The
// edit has already taken away what its mentions no longer give (SettleNotificationsAfterEdit), before the run
// stored anything; telling them now would bring back a mention the edit took out.
var errEditedMeanwhile = errors.New("message edited while its notifications were being stored")

// editReads is how often a page is read at most, the first time included, when edits keep coming in between;
// after that the job fails and comes again later.
const editReads = 3

// work tells the members of one page and returns the page it read; it reads the page anew if an edit comes
// in between.
func (w *NotifyWorker) work(ctx context.Context, run notifyRun, after uuid.UUID, namedOnly bool) (candidatePage, error) {
	for attempt := 1; ; attempt++ {
		read, err := w.workPage(ctx, run, after, namedOnly)
		if errors.Is(err, errEditedMeanwhile) && attempt < editReads {
			continue
		}
		return read, err
	}
}

// workPage reads one page of members and tells them, as the message stood when they were read.
func (w *NotifyWorker) workPage(ctx context.Context, run notifyRun, after uuid.UUID, namedOnly bool) (candidatePage, error) {
	read, err := w.candidates(ctx, run, after, namedOnly)
	if err != nil || len(read.found) == 0 {
		return read, err
	}
	w.locate(ctx, run.spaceID, read.about, read.found)
	members := make([]told, 0, len(read.found))
	for _, member := range read.found {
		kind, ok := read.about.reason(member)
		if !ok {
			continue
		}
		members = append(members, told{
			candidate:    member,
			kind:         kind,
			mail:         member.email && (member.quietUntil != nil || member.status != openapi.Online),
			wake:         w.push && member.push && member.quietUntil == nil && member.status == openapi.Offline,
			notFollowing: read.about.rootID != nil && !member.follows,
		})
	}
	if len(members) == 0 {
		return read, nil
	}
	return read, w.tell(ctx, run.spaceID, read.about, members)
}

func (w *NotifyWorker) Work(ctx context.Context, job *river.Job[NotifyArgs]) error {
	args := job.Args
	run := notifyRun{spaceID: args.SpaceID, messageID: args.MessageID}
	// Whom the message names, by name or through its groups, comes first, on pages of their own: the limit
	// below must not leave out somebody it addresses by name.
	named := uuid.Nil
	for range notifyNamedPages {
		read, err := w.work(ctx, run, named, true)
		if err != nil {
			return err
		}
		if !read.full {
			break
		}
		named = read.last
	}
	last, err := w.workRest(ctx, run)
	if err != nil {
		return err
	}
	cut := last.full
	if last.about.message.ConversationSeq != nil {
		run.followers = true
		if last, err = w.workRest(ctx, run); err != nil {
			return err
		}
	}
	if cut || last.full {
		slog.WarnContext(ctx, "message concerns more members than one job tells", "spaceId", args.SpaceID, "messageId", args.MessageID)
	}
	return nil
}

// workRest tells whom the message concerns without naming them, page after page, and returns the last page it read;
// that one is full if notifyPages were not enough.
func (w *NotifyWorker) workRest(ctx context.Context, run notifyRun) (candidatePage, error) {
	var read candidatePage
	for range notifyPages {
		next, err := w.work(ctx, run, read.last, false)
		if err != nil || !next.full {
			return next, err
		}
		read = next
	}
	return read, nil
}

// NotifyNamedWorker runs NotifyNamedArgs with the code of NotifyWorker: the page of whom the message names,
// cut down to the members the edit names anew.
type NotifyNamedWorker struct {
	river.WorkerDefaults[NotifyNamedArgs]
	notify *NotifyWorker
}

func NewNotifyNamedWorker(notify *NotifyWorker) *NotifyNamedWorker {
	return &NotifyNamedWorker{notify: notify}
}

func (w *NotifyNamedWorker) Timeout(*river.Job[NotifyNamedArgs]) time.Duration {
	return notifyTimeout
}

func (w *NotifyNamedWorker) Work(ctx context.Context, job *river.Job[NotifyNamedArgs]) error {
	args := job.Args
	if len(args.MemberIDs) == 0 {
		return nil
	}
	// Through a group, an edit can name more members than one page holds.
	run := notifyRun{spaceID: args.SpaceID, messageID: args.MessageID, only: args.MemberIDs}
	named := uuid.Nil
	for range notifyNamedPages {
		read, err := w.notify.work(ctx, run, named, true)
		if err != nil {
			return err
		}
		if !read.full {
			return nil
		}
		named = read.last
	}
	return nil
}

// DigestArgs sends a member the e-mail about what they have not read in a space. worker inserts the job
// with every notification that belongs into an e-mail, to run DigestDelay later, or at the end of the quiet time of
// the account if that is later; within that time one job stands for all of them. api inserts it when the person ends a
// quiet time early (internal/accounts).
type DigestArgs struct {
	SpaceID  uuid.UUID `json:"spaceId"`
	MemberID uuid.UUID `json:"memberId"`
}

func (DigestArgs) Kind() string { return "notification_digest" }

func (DigestArgs) InsertOpts() river.InsertOpts {
	// One job per member and span of time. A notification falls into the span DigestDelay ahead, whose job
	// has not run yet: so every notification has a job that looks at it once it is old enough. An e-mail
	// the mail server does not take for some hours is not sent days later.
	return river.InsertOpts{
		Queue: QueueDigests, MaxAttempts: 10, UniqueOpts: river.UniqueOpts{ByArgs: true, ByPeriod: DigestDelay},
	}
}

type DigestWorker struct {
	river.WorkerDefaults[DigestArgs]
	service  *Service
	presence Presence
	sender   mail.Sender
	warned   ops.Seldom
}

func NewDigestWorker(service *Service, presence Presence, sender mail.Sender) *DigestWorker {
	return &DigestWorker{service: service, presence: presence, sender: sender}
}

func (w *DigestWorker) Timeout(*river.Job[DigestArgs]) time.Duration {
	return digestTimeout
}

// digest is what one run found.
type digest struct {
	// message is the e-mail to send; nil if nothing is unread or the member wants none.
	message *mail.Message
	// recipient is the account it goes to, with the copy of its address the message names.
	recipient dbgen.GetNotificationRecipientRow
	// claimed: the run has marked the notifications it looked at as those of its job. Exactly those count
	// as said afterwards: not what another transaction stores while the e-mail goes out, and not what
	// another job of the same member has marked for an e-mail of its own.
	claimed bool
	// wait is how long the oldest unread one still has until it is DigestDelay old.
	wait time.Duration
	// quiet is how long the account is still quiet: the run looked at nothing and comes again after that.
	quiet time.Duration
}

func (w *DigestWorker) read(ctx context.Context, jobID int64, args DigestArgs) (digest, error) {
	var found digest
	s := w.service
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		found = digest{}
		if scope.Space.DeletedAt != nil {
			return nil
		}
		recipient, err := scope.Queries.GetNotificationRecipient(ctx, dbgen.GetNotificationRecipientParams{SpaceID: args.SpaceID, MemberID: args.MemberID})
		if isNoRows(err) {
			// Not an active member any more: nothing of the space is theirs to hear of.
			return nil
		}
		if err != nil {
			return fmt.Errorf("load recipient: %w", err)
		}
		// Before anything is claimed: what waits stays free for whichever job runs once the quiet time is over.
		if now := s.now(); recipient.NotifyEmail {
			if until := recipient.Quiet.At(now, recipient.TimeZone).Until; until != nil {
				found.quiet = until.Sub(now)
				return nil
			}
		}
		err = scope.Queries.ClaimNotificationMails(ctx, dbgen.ClaimNotificationMailsParams{
			JobID: &jobID, SpaceID: args.SpaceID, MemberID: args.MemberID, StaleSeconds: digestClaim.Seconds(),
		})
		if err != nil {
			return fmt.Errorf("claim notifications: %w", err)
		}
		found.claimed = true
		rows, err := scope.Queries.ListNotificationsToMail(ctx, dbgen.ListNotificationsToMailParams{
			SpaceID: args.SpaceID, MemberID: args.MemberID, JobID: &jobID, MaxRows: digestLines + 1,
		})
		if err != nil {
			return fmt.Errorf("list unread notifications: %w", err)
		}
		if len(rows) == 0 {
			// Read in the meantime, or another job of the member holds it: what this one claimed is settled
			// without an e-mail.
			return nil
		}
		// The list starts with the oldest.
		if age := rows[0].ReadAt.Sub(rows[0].Oldest); age < DigestDelay {
			found.wait = DigestDelay - age
			return nil
		}
		if !recipient.NotifyEmail {
			// Switched off since: what waits is settled without an e-mail.
			return nil
		}
		language := locale.Resolve(recipient.Locale, "")
		more := len(rows) > digestLines
		if more {
			rows = rows[:digestLines]
		}
		var direct []uuid.UUID
		for _, row := range rows {
			if row.ConversationKind == kindDM || row.ConversationKind == kindGroupDM {
				direct = append(direct, row.ConversationID)
			}
		}
		others := map[uuid.UUID][]string{}
		people, own := map[uuid.UUID]int{}, ""
		if len(direct) > 0 {
			participants, err := scope.Queries.ListParticipants(ctx, dbgen.ListParticipantsParams{SpaceID: args.SpaceID, ConversationIds: direct})
			if err != nil {
				return fmt.Errorf("list participants: %w", err)
			}
			for _, participant := range participants {
				people[participant.ConversationID]++
				if participant.ID == args.MemberID {
					own = participant.Name
				} else if participant.Name != "" {
					others[participant.ConversationID] = append(others[participant.ConversationID], participant.Name)
				}
			}
		}
		lines := make([]digestLine, 0, len(rows))
		for _, row := range rows {
			place := "#" + row.ConversationName
			if row.ConversationKind == kindDM || row.ConversationKind == kindGroupDM {
				place = directPlace(language, others[row.ConversationID])
				if people[row.ConversationID] == 1 {
					// Only a reminder comes from there: nobody else writes in it.
					place = ownPlace(language, own)
				}
			}
			lines = append(lines, digestLine{place: place, kind: row.Kind, count: row.Messages})
		}
		message := digestLetter(language, scope.Space.Name, s.public.Space(scope.Space.Slug), lines, more).Message(recipient.Email)
		found.message = &message
		found.recipient = recipient
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return digest{}, nil
	}
	return found, err
}

// settle marks what the job claimed as said.
func (w *DigestWorker) settle(ctx context.Context, jobID int64, args DigestArgs) error {
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		err := scope.Queries.SettleNotificationMails(ctx, dbgen.SettleNotificationMailsParams{
			SpaceID: args.SpaceID, MemberID: args.MemberID, JobID: &jobID,
		})
		if err != nil {
			return fmt.Errorf("settle notifications: %w", err)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

func (w *DigestWorker) Work(ctx context.Context, job *river.Job[DigestArgs]) error {
	args := job.Args
	found, err := w.read(ctx, job.ID, args)
	if err != nil {
		return err
	}
	if found.quiet > 0 {
		return river.JobSnooze(found.quiet)
	}
	if !found.claimed {
		return nil
	}
	if found.wait > 0 {
		// What was older has been read; what is left came later and gets its full time. It stays claimed
		// by this job, which looks at it again then.
		return river.JobSnooze(found.wait)
	}
	if found.message != nil {
		// Somebody who is at a browser right now sees what is unread there. A store that does not answer
		// leaves them away: the e-mail is the channel that must not get lost.
		status, err := w.presence.Status(ctx, args.SpaceID, args.MemberID)
		if err != nil && w.warned.Due(time.Now(), presenceWarnings) {
			slog.WarnContext(ctx, "presence of the recipient is unknown; the e-mail goes out", "spaceId", args.SpaceID, "error", err)
		}
		if err != nil || status != openapi.Online {
			if err := w.send(ctx, args, found); err != nil {
				return err
			}
		}
	}
	// Also while the pod stops: what is not settled goes out a second time.
	noteCtx, cancel := queue.Lasting(ctx)
	defer cancel()
	return w.settle(noteCtx, job.ID, args)
}

// send delivers the e-mail of a run to the account's address (docs/specification.md 5.3). Outside of the transaction:
// a slow mail server must not hold a connection to the database. Sent before it is settled: a failure in between sends
// the e-mail twice rather than never.
func (w *DigestWorker) send(ctx context.Context, args DigestArgs, found digest) error {
	recipient := found.recipient
	if recipient.Email == "" {
		// Nowhere to write to: what waits is settled without an e-mail, as when the member wants none.
		return nil
	}
	message := *found.message
	message.To = recipient.Email
	if err := w.sender.Send(ctx, message); err != nil {
		if !mail.Permanent(err) {
			return err
		}
		// The address takes no mail; a later attempt changes nothing about that.
		slog.WarnContext(ctx, "e-mail about unread messages refused for good", "spaceId", args.SpaceID, "error", err)
	}
	return nil
}

// NotificationCleanupArgs removes notifications nobody will read any more. The job is periodic and carries
// nothing.
type NotificationCleanupArgs struct{}

func (NotificationCleanupArgs) Kind() string { return "notification_cleanup" }

func (NotificationCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type NotificationCleanupWorker struct {
	river.WorkerDefaults[NotificationCleanupArgs]
	service *Service
}

func NewNotificationCleanupWorker(service *Service) *NotificationCleanupWorker {
	return &NotificationCleanupWorker{service: service}
}

func (w *NotificationCleanupWorker) Timeout(*river.Job[NotificationCleanupArgs]) time.Duration {
	return notificationCleanupTimeout
}

func (w *NotificationCleanupWorker) Work(ctx context.Context, _ *river.Job[NotificationCleanupArgs]) error {
	s := w.service
	before := s.now().Add(-NotificationRetention)
	var total int64
	done := false
	for range notificationCleanupRounds {
		var removed int32
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			if err := db.AllowLonger(ctx, tx, notificationCleanupTimeout); err != nil {
				return err
			}
			var err error
			removed, err = queries.RemoveOldNotifications(ctx, dbgen.RemoveOldNotificationsParams{CreatedBefore: before, MaxRows: notificationCleanupBatch})
			return err
		})
		if err != nil {
			return fmt.Errorf("remove old notifications: %w", err)
		}
		total += int64(removed)
		if removed < notificationCleanupBatch {
			done = true
			break
		}
	}
	if total > 0 {
		slog.InfoContext(ctx, "old notifications removed", "count", total)
	}
	if !done {
		// More is left than one run removes: the job goes on shortly, not a day later.
		slog.WarnContext(ctx, "more old notifications than one run removes; the job goes on")
		return river.JobSnooze(notificationCleanupPause)
	}
	return nil
}
