package chat

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Self-deleting messages (docs/specification.md 3.7). What such a message says stands in a table of its own and
// messages.body stays empty: whatever reads messages has nothing to give away, and does not have to know about them.
// The text comes out in one place, OpenMessage. Every time is that of the database, so the clocks of the pods do not
// matter.

// MaxSelfDeletingDays is after how many days a self-deleting message goes for everybody at the latest. Clients read it
// from x-limits of openapi/openapi.yaml; a test keeps both in step.
const MaxSelfDeletingDays = 7

// readableFor returns for how many seconds a request wants its message to be readable once it is opened, nil for a
// message that does not delete itself. preparePost checks the number.
func readableFor(asked *openapi.SelfDeletingCreate) *openapi.ReadableSeconds {
	if asked == nil {
		return nil
	}
	return &asked.ReadableSeconds
}

// maySelfDelete checks whether the acting member may send a message that deletes itself into the conversation. The caller
// holds the conversation.
func maySelfDelete(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation) error {
	if !scope.Space.SelfDeletingMessages {
		return apierror.Forbidden()
	}
	// In the chat with oneself, or with bots alone, nobody is there who could open it. That a channel is empty, its author
	// sees from the count.
	if conversation.DmKey != nil {
		reachable, err := scope.Queries.HasOtherPerson(ctx, dbgen.HasOtherPersonParams{
			SpaceID: scope.Space.ID, ConversationID: conversation.ID, MemberID: scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("look for somebody who could open the message: %w", err)
		}
		if !reachable {
			return invalidField("selfDeleting", apierror.FieldNotAllowed)
		}
	}
	// The copy in the other space would be out of reach.
	link, err := activeLink(ctx, scope.Queries, scope.Space.ID, conversation.ID)
	if err != nil {
		return err
	}
	if link != nil {
		return apierror.ChannelShared()
	}
	return nil
}

// storeSelfDeleting stores what a message says that was just stored without its text, and queues the job that deletes it
// at its end at the latest.
func (s *Service) storeSelfDeleting(ctx context.Context, scope *tenant.Scope, message dbgen.Message, text string, readable openapi.ReadableSeconds) error {
	endsAt, err := scope.Queries.CreateSelfDeletingMessage(ctx, dbgen.CreateSelfDeletingMessageParams{
		SpaceID: message.SpaceID, MessageID: message.ID, Body: text,
		ReadableSeconds: int32(readable), LongestDays: MaxSelfDeletingDays,
	})
	if err != nil {
		return fmt.Errorf("store text of self-deleting message: %w", err)
	}
	return s.queueSelfDeletingEnd(ctx, scope, message.ID, endsAt)
}

func (s *Service) queueSelfDeletingEnd(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, at time.Time) error {
	args := SelfDeletingEndArgs{SpaceID: scope.Space.ID, MessageID: messageID, At: at}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, args, &river.InsertOpts{ScheduledAt: at}); err != nil {
		return fmt.Errorf("queue end of self-deleting message: %w", err)
	}
	return nil
}

// selfDeletingAmong returns which of the messages delete themselves, by their ID. Only a message without text can be one.
func selfDeletingAmong(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) (map[uuid.UUID]openapi.SelfDeleting, error) {
	var ids []uuid.UUID
	for _, message := range messages {
		if message.Body == "" && message.DeletedAt == nil {
			ids = append(ids, message.ID)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := scope.Queries.ListSelfDeletingAmong(ctx, dbgen.ListSelfDeletingAmongParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("look for self-deleting messages: %w", err)
	}
	found := make(map[uuid.UUID]openapi.SelfDeleting, len(rows))
	for _, row := range rows {
		found[row.MessageID] = openapi.SelfDeleting{ReadableSeconds: openapi.ReadableSeconds(row.ReadableSeconds), EndsAt: row.EndsAt}
	}
	return found, nil
}

// notSelfDeleting refuses with forbidden what a self-deleting message does not take part in: an edit, a reply, a pin, a
// saved entry. Each would keep something of it, or say something about a text that nobody is to know.
func notSelfDeleting(ctx context.Context, scope *tenant.Scope, message dbgen.Message) error {
	found, err := selfDeletingAmong(ctx, scope, []dbgen.Message{message})
	if err != nil {
		return err
	}
	if len(found) > 0 {
		return apierror.Forbidden()
	}
	return nil
}

// textToTell returns what a message says, for finding out whom it names: the text of a self-deleting one stands apart.
// Nothing of it may reach anybody (notificationBody).
func textToTell(ctx context.Context, scope *tenant.Scope, message dbgen.Message) (string, error) {
	if message.Body != "" {
		return message.Body, nil
	}
	text, err := scope.Queries.GetSelfDeletingText(ctx, dbgen.GetSelfDeletingTextParams{SpaceID: message.SpaceID, MessageID: message.ID})
	if isNoRows(err) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("load text of self-deleting message: %w", err)
	}
	return text, nil
}

// wholeSeconds rounds up what is left of a time; 0 once it is over.
func wholeSeconds(left float64) int {
	return int(math.Ceil(max(left, 0)))
}

// OpenMessage hands out what a self-deleting message says, the only way to it. The first call starts the time of the
// member; every further one answers with what is left. When it is over, nobody gets the text any more, whether or not
// the job that deletes the message has run.
func (s *Service) OpenMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) (openapi.OpenedMessage, error) {
	var result openapi.OpenedMessage
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.OpenedMessage{}
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		// Whoever deletes the message, and whoever else opens it, waits: an opening is counted once, and none is stored
		// for a message that is gone.
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if message.DeletedAt != nil {
			return apierror.NotFound()
		}
		row, err := scope.Queries.GetSelfDeletingMessage(ctx, dbgen.GetSelfDeletingMessageParams{
			SpaceID: spaceID, MessageID: messageID, MemberID: scope.Member.ID,
		})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load self-deleting message: %w", err)
		}
		left := row.SecondsLeft
		if message.AuthorID != scope.Member.ID {
			if !row.MayOpen {
				return apierror.Forbidden()
			}
			if left <= 0 {
				return apierror.OpeningEnded()
			}
			if left, err = s.openFor(ctx, scope, message, int(row.ReadableSeconds)); err != nil {
				return err
			}
		}
		if left <= 0 {
			return apierror.OpeningEnded()
		}
		// Shown as the message would be if it stood in the open, for this member alone: the names behind its identifiers
		// are those they may see.
		message.Body = row.Body
		shown, err := s.show(ctx, scope, message)
		if err != nil {
			return err
		}
		result = openapi.OpenedMessage{
			Body: shown.Body, Mentions: shown.Mentions, GroupMentions: shown.GroupMentions, CustomEmoji: []openapi.CustomEmojiRef{},
			SecondsLeft: wholeSeconds(left),
		}
		for _, ref := range *shown.CustomEmoji {
			// Those of its reactions the message shows itself.
			if strings.Contains(shown.Body, ref.Id.String()) {
				result.CustomEmoji = append(result.CustomEmoji, ref)
			}
		}
		return nil
	})
	return result, err
}

// openFor notes that the acting member has opened the message, unless they had before, and returns for how many seconds
// they may read it. The first time queues the job at the end of theirs, tells their other devices, and tells the author
// how many have opened it. The caller holds the message.
func (s *Service) openFor(ctx context.Context, scope *tenant.Scope, message dbgen.Message, readableSeconds int) (float64, error) {
	spaceID := scope.Space.ID
	openedAt, err := scope.Queries.OpenMessage(ctx, dbgen.OpenMessageParams{SpaceID: spaceID, MessageID: message.ID, MemberID: scope.Member.ID})
	switch {
	case err == nil:
		if err := s.queueSelfDeletingEnd(ctx, scope, message.ID, openedAt.Add(time.Duration(readableSeconds)*time.Second)); err != nil {
			return 0, err
		}
		count, err := countOpenings(ctx, scope, message.ID)
		if err != nil {
			return 0, err
		}
		scope.Emit(events.ToMember(spaceID, message.AuthorID), openapi.MessageOpenedEvent{
			Type: openapi.MessageOpened, SpaceId: spaceID, ConversationId: message.ConversationID, MessageId: message.ID,
			Opened: count.Opened, Readers: count.Readers,
		})
		scope.Emit(events.ToMember(spaceID, scope.Member.ID), openapi.OpeningsChangedEvent{Type: openapi.OpeningsChanged, SpaceId: spaceID})
	case !isNoRows(err):
		return 0, fmt.Errorf("note opening: %w", err)
	}
	left, err := scope.Queries.GetOpeningSecondsLeft(ctx, dbgen.GetOpeningSecondsLeftParams{
		SpaceID: spaceID, MessageID: message.ID, MemberID: scope.Member.ID,
	})
	if err != nil {
		return 0, fmt.Errorf("work out what is left of an opening: %w", err)
	}
	return left, nil
}

func countOpenings(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (openapi.MessageOpeningCount, error) {
	row, err := scope.Queries.CountOpenings(ctx, dbgen.CountOpeningsParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if err != nil {
		return openapi.MessageOpeningCount{}, fmt.Errorf("count openings: %w", err)
	}
	return openapi.MessageOpeningCount{Opened: int(row.Opened), Readers: int(row.Readers)}, nil
}

// CountMessageOpenings tells the author of a self-deleting message how many have opened it, of how many. Nobody else
// learns it, whatever they may do in the space.
func (s *Service) CountMessageOpenings(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) (openapi.MessageOpeningCount, error) {
	var result openapi.MessageOpeningCount
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		found, err := selfDeletingAmong(ctx, scope, []dbgen.Message{message})
		if err != nil {
			return err
		}
		if len(found) == 0 {
			return apierror.NotFound()
		}
		if message.AuthorID != scope.Member.ID {
			return apierror.Forbidden()
		}
		result, err = countOpenings(ctx, scope, messageID)
		return err
	})
	return result, err
}

// openingCursor is the position in the list of what a member has opened: the last entry of a page.
type openingCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

// ListMessageOpenings returns a page of the self-deleting messages the member has opened in a space, the latest first,
// with how long they may still read each. A message says it to nobody (docs/specification.md 5.8).
func (s *Service) ListMessageOpenings(ctx context.Context, accountID, spaceID uuid.UUID, cursor *string, limit *int) (openapi.MessageOpeningList, error) {
	var list openapi.MessageOpeningList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Before everything: later than any entry, behind any id.
	position := openingCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	if year := position.At.Year(); year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.MessageOpeningList{Items: []openapi.MessageOpening{}}
		rows, err := scope.Queries.ListOpenings(ctx, dbgen.ListOpeningsParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, BeforeAt: position.At, BeforeID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list openings: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, openapi.MessageOpening{MessageId: row.MessageID, SecondsLeft: wholeSeconds(row.SecondsLeft)})
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(openingCursor{At: last.OpenedAt, ID: last.MessageID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// SelfDeletingEndArgs deletes a self-deleting message if it has had its time (docs/specification.md 3.7). One job is
// queued with the message, for its end at the latest, and one with each opening, for the end of that reader's time.
type SelfDeletingEndArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
	// At is the moment the job is for, by the clock of the database.
	At time.Time `json:"at"`
}

func (SelfDeletingEndArgs) Kind() string { return "self_deleting_end" }

// InsertOpts puts the job where nobody waits for it: past its time, the server hands out no text anyway.
func (SelfDeletingEndArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

// SelfDeletingEndWorker deletes self-deleting messages. What it goes by stands in the database: it does nothing while
// somebody may still open or read the message, and nothing for one that is gone.
type SelfDeletingEndWorker struct {
	river.WorkerDefaults[SelfDeletingEndArgs]
	service *Service
}

func NewSelfDeletingEndWorker(service *Service) *SelfDeletingEndWorker {
	return &SelfDeletingEndWorker{service: service}
}

func (w *SelfDeletingEndWorker) Work(ctx context.Context, job *river.Job[SelfDeletingEndArgs]) error {
	s, args := w.service, job.Args
	var early float64
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		early = 0
		// Asked without a lock first: in a large channel, most openings end while others are still to come.
		end, err := selfDeletingEnd(ctx, scope, args)
		if err != nil || end == nil {
			return err
		}
		if end.SecondsEarly > 0 {
			early = end.SecondsEarly
			return nil
		}
		if !end.IsOver {
			return nil
		}
		return s.endSelfDeleting(ctx, scope, args, end.ConversationID)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	if early > 0 {
		// The clock of the pod runs ahead of that of the database.
		return river.JobSnooze(time.Duration(early*float64(time.Second)) + time.Second)
	}
	return nil
}

// selfDeletingEnd reads whether the message of a job has had its time, nil if it is gone.
func selfDeletingEnd(ctx context.Context, scope *tenant.Scope, args SelfDeletingEndArgs) (*dbgen.GetSelfDeletingEndRow, error) {
	end, err := scope.Queries.GetSelfDeletingEnd(ctx, dbgen.GetSelfDeletingEndParams{SpaceID: args.SpaceID, MessageID: args.MessageID, Due: args.At})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("look at the end of a self-deleting message: %w", err)
	}
	return &end, nil
}

// endSelfDeleting deletes a self-deleting message that has had its time, as its author would.
func (s *Service) endSelfDeleting(ctx context.Context, scope *tenant.Scope, args SelfDeletingEndArgs, conversationID uuid.UUID) error {
	_, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: conversationID})
	if isNoRows(err) {
		// Deleted: another job removes it with everything in it.
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock conversation: %w", err)
	}
	message, err := scope.Queries.LockMessage(ctx, dbgen.LockMessageParams{SpaceID: args.SpaceID, ConversationID: conversationID, ID: args.MessageID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock message: %w", err)
	}
	if message.DeletedAt != nil {
		// Whoever deleted the message took the text along, except for a pod of the previous release, which does not know that
		// it stands here.
		return dropSelfDeleting(ctx, scope, args.MessageID)
	}
	end, err := selfDeletingEnd(ctx, scope, args)
	if err != nil || end == nil || !end.IsOver {
		return err
	}
	deleted, pin, err := s.erase(ctx, scope, args.MessageID)
	if err != nil {
		return err
	}
	return s.announceErased(ctx, scope, deleted, pin, message.AuthorID)
}

// dropSelfDeleting removes what a message says that deletes itself, and who has opened it. The caller holds the message.
func dropSelfDeleting(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) error {
	if err := scope.Queries.DeleteSelfDeletingMessage(ctx, dbgen.DeleteSelfDeletingMessageParams{SpaceID: scope.Space.ID, MessageID: messageID}); err != nil {
		return fmt.Errorf("remove text of self-deleting message: %w", err)
	}
	return nil
}
