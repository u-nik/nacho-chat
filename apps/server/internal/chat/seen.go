package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What the others have seen of one's own direct messages (docs/specification.md 3.13). It is kept apart from the read
// state, which goes back and forth by hand: a member's own row says up to where they have seen the conversation and,
// per author, which of their messages is the newest among those. An author learns of nothing but their own.

// learnsOfSeen reports whether the acting member may learn at all what others have seen, as far as the space and the way
// they come decide it: a person at the web client. Whether they share it themselves, the queries ask.
func learnsOfSeen(scope *tenant.Scope) bool {
	return scope.Space.ShowSeen && !scope.Member.Bot && scope.Via == nil
}

// peopleSeeing returns the other people of a direct message among whom it shows what was seen; none in a channel, in the
// chat with oneself and where the others are only bots. With somebody of another space in it, there are none either: what
// they read there is not copied.
func peopleSeeing(participants []openapi.MemberRef, reader uuid.UUID) []openapi.MemberRef {
	var people []openapi.MemberRef
	for _, participant := range participants {
		switch {
		case participant.Kind == openapi.MemberKindExternal:
			return nil
		case participant.Kind == openapi.MemberKindPerson && participant.Id != reader:
			people = append(people, participant)
		}
	}
	return people
}

// annotateSeen adds to the direct messages among the conversations what has been seen there. The participants are in the
// views already.
func annotateSeen(ctx context.Context, scope *tenant.Scope, views []openapi.Conversation) error {
	if !learnsOfSeen(scope) {
		return nil
	}
	reader := scope.Member.ID
	var ids []uuid.UUID
	for _, view := range views {
		if view.Membership != nil && len(peopleSeeing(view.Participants, reader)) > 0 {
			ids = append(ids, view.Id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := scope.Queries.ListSeen(ctx, dbgen.ListSeenParams{SpaceID: scope.Space.ID, ReaderID: reader, ConversationIds: ids})
	if err != nil {
		return fmt.Errorf("list what was seen: %w", err)
	}
	seats := map[uuid.UUID]map[uuid.UUID]dbgen.ListSeenRow{}
	for _, row := range rows {
		if seats[row.ConversationID] == nil {
			seats[row.ConversationID] = map[uuid.UUID]dbgen.ListSeenRow{}
		}
		seats[row.ConversationID][row.MemberID] = row
	}
	for i := range views {
		if seat := seats[views[i].Id]; seat != nil && views[i].Membership != nil {
			views[i].Membership.Seen = seenView(seat, peopleSeeing(views[i].Participants, reader), reader)
		}
	}
	return nil
}

// seenView shows what was seen in one direct message, nil for a reader who does not share it themselves.
func seenView(seats map[uuid.UUID]dbgen.ListSeenRow, people []openapi.MemberRef, reader uuid.UUID) *openapi.ConversationSeen {
	own := seats[reader]
	if !own.Shares {
		return nil
	}
	view := &openapi.ConversationSeen{LastSeenSeq: own.SeenSeq, Others: []openapi.SeenBy{}}
	active, everybody := 0, true
	for _, person := range people {
		seat := seats[person.Id]
		if seat.SeenSeq > 0 {
			view.Others = append(view.Others, openapi.SeenBy{MemberId: person.Id, LastSeenSeq: seat.SeenSeq})
		}
		if person.Status == openapi.MemberStatus(statusActive) {
			active++
			everybody = everybody && seat.Shares
		}
	}
	// With only one person left, "not everybody" would name them.
	if active > 1 {
		view.EverybodyShares = &everybody
	}
	return view
}

// noteSeen notes that the acting member had the messages up to upTo in view, and tells the authors of what is new to
// them. Nothing happens where nobody learns of it. What was seen stays seen: a smaller number changes nothing.
func noteSeen(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, upTo int64) error {
	if isChannel(conversation) || !learnsOfSeen(scope) {
		return nil
	}
	participants, err := participantsOf(ctx, scope.Queries, scope.Space.ID, []dbgen.Conversation{conversation})
	if err != nil {
		return err
	}
	reader := scope.Member.ID
	if len(peopleSeeing(participants[conversation.ID], reader)) == 0 {
		return nil
	}
	own, err := scope.Queries.LockSeen(ctx, dbgen.LockSeenParams{SpaceID: scope.Space.ID, ConversationID: conversation.ID, MemberID: reader})
	if err != nil {
		return fmt.Errorf("lock what was seen: %w", err)
	}
	// Asked with the row held: somebody who switches it off afterwards has their job wait for this one (SeenForgetArgs).
	resets, err := scope.Queries.GetSeenResets(ctx, dbgen.GetSeenResetsParams{SpaceID: scope.Space.ID, MemberID: reader})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("check who shares what was seen: %w", err)
	}
	before := own.SeenSeq
	if own.SeenResets != resets {
		before = 0
	}
	if upTo <= before {
		return nil
	}
	if own.SeenResets != resets {
		// What was taken back is overwritten below, and the job that would have told its authors finds nothing left.
		taken := []dbgen.ForgetSeenRow{{ConversationID: conversation.ID, SeenOf: own.SeenOf}}
		if err := tellAuthors(ctx, scope, taken, dbgen.ListSeenAudienceParams{ConversationIds: []uuid.UUID{conversation.ID}, MemberID: &reader}, false); err != nil {
			return err
		}
	}
	authors, err := scope.Queries.ListAuthorsSeen(ctx, dbgen.ListAuthorsSeenParams{
		SpaceID: scope.Space.ID, ConversationID: conversation.ID, ReaderID: reader, AfterSeq: before, UntilSeq: upTo,
	})
	if err != nil {
		return fmt.Errorf("list authors of what was seen: %w", err)
	}
	seen := make(map[uuid.UUID]int64, len(authors))
	for _, author := range authors {
		seen[author.AuthorID] = author.Seq
		if author.Hears {
			scope.Emit(events.ToMember(scope.Space.ID, author.AuthorID), openapi.SeenEvent{
				Type: openapi.SeenUpdated, SpaceId: scope.Space.ID, ConversationId: conversation.ID, MemberId: reader, LastSeenSeq: author.Seq,
			})
		}
	}
	stored, err := json.Marshal(seen)
	if err != nil {
		return fmt.Errorf("encode what was seen: %w", err)
	}
	err = scope.Queries.NoteSeen(ctx, dbgen.NoteSeenParams{
		SpaceID: scope.Space.ID, ConversationID: conversation.ID, MemberID: reader, SeenSeq: upTo, Seen: stored, Resets: resets,
	})
	if err != nil {
		return fmt.Errorf("note what was seen: %w", err)
	}
	return nil
}

// ShowSeenChanged follows the switch of a space (SpaceSettings.showSeen): every answer obeys it from the commit on, the
// open pages reload their conversations, and what was stored goes. The caller holds the space.
func (s *Service) ShowSeenChanged(ctx context.Context, change Change, shown bool) error {
	event := openapi.ConversationsChangedEvent{Type: openapi.ConversationsChanged, SpaceId: change.SpaceID}
	change.Outbox.Emit(events.ToSpace(change.SpaceID), event)
	change.Outbox.Emit(events.ToGuests(change.SpaceID), event)
	if shown {
		return nil
	}
	if _, err := s.jobs.InsertTx(ctx, change.Tx, SeenForgetArgs{SpaceID: change.SpaceID}, nil); err != nil {
		return fmt.Errorf("queue deletion of what was seen: %w", err)
	}
	return nil
}

const (
	seenForgetTimeout = 2 * time.Minute
	seenForgetBatch   = 500
)

// SeenForgetArgs deletes what was seen in the direct messages of a space and no longer counts, because the space, the
// person or both have switched it off since, or because the account is gone. With a member it is about theirs alone, and
// the others in them hear that something has changed for them; an account queues it for each space it is a member of
// when it switches this on or off: the transaction of that change sees no space.
type SeenForgetArgs struct {
	SpaceID  uuid.UUID  `json:"spaceId"`
	MemberID *uuid.UUID `json:"memberId,omitempty"`
}

func (SeenForgetArgs) Kind() string { return "seen_forget" }

// InsertOpts: somebody waits for what a person switches off to go from the pages of the others; for a whole space, their
// pages reload with the switch itself.
func (a SeenForgetArgs) InsertOpts() river.InsertOpts {
	if a.MemberID == nil {
		return river.InsertOpts{Queue: queue.Maintenance}
	}
	return river.InsertOpts{}
}

type SeenForgetWorker struct {
	river.WorkerDefaults[SeenForgetArgs]
	service *Service
	batch   int32
}

func NewSeenForgetWorker(service *Service) *SeenForgetWorker {
	return &SeenForgetWorker{service: service, batch: seenForgetBatch}
}

// WithBatchSize makes the worker take that many rows per transaction; for tests of what lies behind the first batch.
func (w *SeenForgetWorker) WithBatchSize(size int32) *SeenForgetWorker {
	w.batch = size
	return w
}

func (w *SeenForgetWorker) Timeout(*river.Job[SeenForgetArgs]) time.Duration {
	return seenForgetTimeout
}

// Work goes through the direct messages in batches. It can run again at any time: what counts stays.
func (w *SeenForgetWorker) Work(ctx context.Context, job *river.Job[SeenForgetArgs]) error {
	var last dbgen.LockDirectSeatsRow
	for {
		var seats []dbgen.LockDirectSeatsRow
		err := w.service.tenants.InSpaceAsSystem(ctx, job.Args.SpaceID, func(scope *tenant.Scope) error {
			var err error
			seats, err = scope.Queries.LockDirectSeats(ctx, dbgen.LockDirectSeatsParams{
				SpaceID: scope.Space.ID, MemberID: job.Args.MemberID,
				AfterConversation: last.ConversationID, AfterMember: last.MemberID, MaxRows: w.batch,
			})
			if err != nil {
				return fmt.Errorf("lock direct messages: %w", err)
			}
			if len(seats) == 0 {
				return nil
			}
			return forgetSeen(ctx, scope, seats, job.Args.MemberID)
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return nil
		}
		if err != nil {
			return err
		}
		if len(seats) < int(w.batch) {
			return nil
		}
		last = seats[len(seats)-1]
	}
}

// forgetSeen deletes what no longer counts in these rows, which the caller holds, and tells the authors of what had been
// seen. If it is about one member, it tells everybody in their groups, because whether all of them share it has changed.
// While the space has it switched off, there is nobody to tell: their pages have reloaded. If it is on again by now, some
// of this can be of people who have switched it off themselves since, and their own job finds nothing left to tell of.
func forgetSeen(ctx context.Context, scope *tenant.Scope, seats []dbgen.LockDirectSeatsRow, memberID *uuid.UUID) error {
	rows := dbgen.ForgetSeenParams{SpaceID: scope.Space.ID}
	for _, seat := range seats {
		rows.ConversationIds = append(rows.ConversationIds, seat.ConversationID)
		rows.MemberIds = append(rows.MemberIds, seat.MemberID)
	}
	forgotten, err := scope.Queries.ForgetSeen(ctx, rows)
	if err != nil {
		return fmt.Errorf("delete what was seen: %w", err)
	}
	if !scope.Space.ShowSeen {
		return nil
	}
	audience := dbgen.ListSeenAudienceParams{ConversationIds: rows.ConversationIds, MemberID: memberID}
	return tellAuthors(ctx, scope, forgotten, audience, memberID != nil)
}

// tellAuthors has the authors of what was seen and no longer counts load the conversation again, as far as they are among
// the audience; with groups, also everybody else in a group.
func tellAuthors(ctx context.Context, scope *tenant.Scope, forgotten []dbgen.ForgetSeenRow, among dbgen.ListSeenAudienceParams, groups bool) error {
	type learner struct{ conversation, author uuid.UUID }
	knew := map[learner]bool{}
	for _, row := range forgotten {
		var authors map[uuid.UUID]int64
		if err := json.Unmarshal(row.SeenOf, &authors); err != nil {
			return fmt.Errorf("read what was seen: %w", err)
		}
		for author := range authors {
			knew[learner{row.ConversationID, author}] = true
		}
	}
	among.SpaceID = scope.Space.ID
	audience, err := scope.Queries.ListSeenAudience(ctx, among)
	if err != nil {
		return fmt.Errorf("list who sees what was seen: %w", err)
	}
	for _, other := range audience {
		if knew[learner{other.ConversationID, other.MemberID}] || (groups && other.InGroup) {
			scope.Emit(events.ToMember(scope.Space.ID, other.MemberID), openapi.ConversationChangedEvent{
				Type: openapi.ConversationChanged, SpaceId: scope.Space.ID, ConversationId: other.ConversationID,
			})
		}
	}
	return nil
}
