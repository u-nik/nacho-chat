package imports

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

const (
	// writeBatch is how many messages of the export one transaction writes. It holds only rows nobody else asks for:
	// those of the import and of its channels, which are hidden.
	writeBatch = 200
	// writeSize is how many bytes the messages of a transaction take at most (slack.Message.Size), unless it is a single
	// one: 200 of them can be as many paragraphs, or a book each.
	writeSize = 4 << 20
	// writeRest is how many times as long as a batch took nothing is written after it. An import writes as fast as the
	// database takes it, and whoever sends a message then waits for the same disk (docs/specification.md 4.1). The slower
	// the database is, the longer it is left alone.
	writeRest = 3
	// maxParts is how many messages one of the export becomes at most. More than a file of the export can hold of text
	// that somebody wrote, and still a number the ID of a part has room for.
	maxParts = 250
	// maxBody is more bytes than the text of so many messages can have.
	maxBody = maxParts * chat.MaxMessageLength * utf8.UTFMax
)

// messageID is the ID of a message of the import, or of the first part of a long one. It begins with the time of the
// message, as every ID does (docs/specification.md 5.6), down to the microsecond, and the rest follows from the import,
// the channel and the time: writing a message again finds it, and a reply knows the ID of the message it answers.
func messageID(importID uuid.UUID, channel string, at slack.Timestamp, part int) uuid.UUID {
	seed := sha256.New()
	seed.Write(importID[:])
	seed.Write([]byte(channel))
	seed.Write(binary.BigEndian.AppendUint64(nil, uint64(at)))
	var id uuid.UUID
	binary.BigEndian.PutUint64(id[:], uint64(at/1000)<<16)
	binary.BigEndian.PutUint16(id[6:], 0x7000|uint16(at%1000))
	copy(id[8:], seed.Sum(nil)[:8])
	// The variant, and behind it the part, so that the parts of a message stand in their order.
	id[8] = 0x80 | byte(part>>2)
	id[9] = byte(part<<6) | id[9]&0x3f
	return id
}

// write writes the chosen channels, one after the other, and lets them appear once all of them are there.
func (w *StepWorker) write(ctx context.Context, args StepArgs, until time.Time) (bool, error) {
	current, err := w.load(ctx, args, statusImporting)
	if err != nil {
		return false, err
	}
	archive, err := w.open(ctx, current)
	if err != nil {
		return false, err
	}
	people, err := w.directory(ctx, args.SpaceID, args.ImportID)
	if err != nil {
		return false, err
	}
	all, err := w.channels(ctx, args)
	if err != nil {
		return false, err
	}
	run := &writer{StepWorker: w, args: args, archive: archive, started: current.CreatedAt, people: people, wrote: map[*person]bool{}, at: positionOf(current), channels: map[string]channelRow{}, until: until}
	var chosen []channelRow
	for _, channel := range all {
		run.channels[channel.SourceID] = channel
		if channel.Chosen && channel.ConversationID != nil {
			chosen = append(chosen, channel)
		}
	}
	for _, channel := range chosen {
		if channel.Position < run.at.channel {
			continue
		}
		if finished, err := run.channel(ctx, channel); err != nil || !finished {
			return false, err
		}
		if time.Now().After(until) {
			return false, nil
		}
	}
	return true, w.finish(ctx, args, run.at, current, chosen)
}

// writer writes messages from where the import stands on.
type writer struct {
	*StepWorker
	args    StepArgs
	archive *slack.Archive
	// started is when the import began: nothing in the export can be from later.
	started time.Time
	people  *directory
	// wrote are those of whom the import has noted that they wrote something.
	wrote    map[*person]bool
	channels map[string]channelRow
	at       position
	until    time.Time
}

// channel writes a channel to its end, unless the turn is over before.
func (r *writer) channel(ctx context.Context, channel channelRow) (bool, error) {
	days := r.archive.Days(slack.Channel{Folder: channel.SourceName})
	first, skip := 0, 0
	if channel.Position == r.at.channel {
		first, skip = int(r.at.day), int(r.at.message)
	}
	var waiting []slack.Message
	size := 0
	for i := first; i < len(days); i++ {
		day, err := r.archive.Messages(days[i], r.started)
		if err != nil {
			return false, err
		}
		for n := skip; n < len(day.Entries); n++ {
			message := day.Entries[n].Message()
			more := message.Size()
			if len(waiting) == r.batch || (len(waiting) > 0 && size+more > r.size) {
				if err := r.store(ctx, channel, waiting, position{channel: channel.Position, day: int32(i), message: int32(n)}); err != nil {
					return false, err
				}
				waiting, size = nil, 0
				if time.Now().After(r.until) {
					return false, nil
				}
			}
			waiting, size = append(waiting, message), size+more
		}
		skip = 0
	}
	return true, r.store(ctx, channel, waiting, position{channel: channel.Position + 1})
}

// store writes messages of a channel in one transaction, and notes next as where the import goes on. With the last ones
// of a channel come its pins. Afterwards it leaves the database alone for a while (writeRest).
func (r *writer) store(ctx context.Context, channel channelRow, batch []slack.Message, next position) error {
	began := time.Now()
	var pins []pin
	if next.channel > channel.Position {
		var err error
		if pins, err = r.pins(ctx, channel); err != nil {
			return err
		}
	}
	if err := r.meet(ctx, r.args.SpaceID, r.args.ImportID, r.at, r.needed(batch, pins)); err != nil {
		return err
	}
	drafts := make([]draft, 0, len(batch))
	written, dropped := int32(0), int32(0)
	authors := map[*person]bool{}
	for _, message := range batch {
		parts, ok := r.drafts(channel, message)
		drafts = append(drafts, parts...)
		switch {
		case message.Gone:
		case ok:
			written++
			if author := r.people.find(message.Author.ID); !r.wrote[author] {
				authors[author] = true
			}
		default:
			dropped++
		}
	}
	err := r.tenants.InSpaceAsSystem(ctx, r.args.SpaceID, func(scope *tenant.Scope) error {
		if err := hold(ctx, scope, r.args.ImportID, statusImporting, r.at); err != nil {
			return err
		}
		if err := r.put(ctx, scope, channel, drafts, pins); err != nil {
			return err
		}
		if written > 0 {
			err := scope.Queries.CountImported(ctx, dbgen.CountImportedParams{SpaceID: r.args.SpaceID, ImportID: r.args.ImportID, Position: channel.Position, Messages: written})
			if err != nil {
				return fmt.Errorf("count written messages: %w", err)
			}
		}
		if len(authors) > 0 {
			noted := dbgen.NoteImportAuthorsParams{SpaceID: r.args.SpaceID, ImportID: r.args.ImportID}
			for author := range authors {
				noted.SourceIds = append(noted.SourceIds, author.id)
			}
			if err := scope.Queries.NoteImportAuthors(ctx, noted); err != nil {
				return fmt.Errorf("note who wrote: %w", err)
			}
		}
		if dropped > 0 {
			err := scope.Queries.CountImportChannelContents(ctx, dbgen.CountImportChannelContentsParams{
				SpaceID: r.args.SpaceID, ImportID: r.args.ImportID, Position: channel.Position, Messages: -dropped, Unreadable: dropped,
			})
			if err != nil {
				return fmt.Errorf("count messages nobody can read: %w", err)
			}
		}
		return move(ctx, scope, r.args.ImportID, next)
	})
	if err != nil {
		return err
	}
	r.at = next
	maps.Copy(r.wrote, authors)
	return rest(ctx, writeRest*time.Since(began))
}

// rest waits, unless the job ends before.
func rest(ctx context.Context, wait time.Duration) error {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (r *writer) put(ctx context.Context, scope *tenant.Scope, channel channelRow, drafts []draft, pins []pin) error {
	if len(drafts) > 0 {
		messages, err := withRoots(ctx, scope, drafts)
		if err != nil {
			return err
		}
		if _, err := r.chat.StoreImported(ctx, scope, *channel.ConversationID, messages); err != nil {
			return err
		}
	}
	if len(pins) == 0 {
		return nil
	}
	rows := make([]chat.ImportedPin, 0, len(pins))
	for _, one := range pins {
		by := r.memberOf(one.By)
		if by == uuid.Nil {
			// Whoever pinned it is unknown to the workspace itself.
			continue
		}
		rows = append(rows, chat.ImportedPin{MessageID: messageID(r.args.ImportID, channel.SourceID, one.Message, 0), By: by, At: r.sometime(one.At, one.Message)})
	}
	return chat.PinImported(ctx, scope, *channel.ConversationID, rows)
}

// sometime is a time of the export that can be true, or that of the message it is about.
func (r *writer) sometime(at time.Time, message slack.Timestamp) time.Time {
	if at.Before(message.Time()) || at.After(r.started) {
		return message.Time()
	}
	return at
}

// pins loads the pins of a channel.
func (r *writer) pins(ctx context.Context, channel channelRow) ([]pin, error) {
	var stored []byte
	err := r.tenants.InSpaceAsSystem(ctx, r.args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		stored, err = scope.Queries.GetImportChannelPins(ctx, dbgen.GetImportChannelPinsParams{SpaceID: r.args.SpaceID, ImportID: r.args.ImportID, Position: channel.Position})
		if isNoRows(err) {
			return errMovedOn
		}
		return err
	})
	var pins []pin
	if err == nil {
		err = json.Unmarshal(stored, &pins)
	}
	if err != nil {
		return nil, fmt.Errorf("read pins of channel: %w", err)
	}
	return pins, nil
}

// needed returns everybody a batch names as a member: who wrote, who reacted, who is mentioned, who began a thread whose
// beginning may be missing, and who pinned. Whom the workspace does not know, and who never wrote, is left out.
func (r *writer) needed(batch []slack.Message, pins []pin) []*person {
	var people []*person
	seen := map[*person]bool{}
	add := func(one *person) {
		if one != nil && !seen[one] {
			seen[one] = true
			people = append(people, one)
		}
	}
	for _, message := range batch {
		if message.Author.ID != "" {
			add(r.people.author(message.Author))
		}
		add(r.people.find(message.ThreadAuthor))
		for _, reaction := range message.Reactions {
			for _, by := range reaction.By {
				add(r.people.find(by))
			}
		}
		for id := range named(message.Text) {
			add(r.people.find(id))
		}
	}
	for _, one := range pins {
		add(r.people.find(one.By))
	}
	return people
}

// named returns whom and what a text names with a token: the first ones, as many as a message may (chat). The others
// stand there with their plain name.
func named(text slack.Text) map[string]bool {
	ids := map[string]bool{}
	for _, mention := range text.Mentions() {
		if len(ids) == chat.MaxMentionsPerMessage {
			break
		}
		ids[mention.ID] = true
	}
	return ids
}

// memberOf returns the member behind an ID of the workspace, uuid.Nil if there is none.
func (r *writer) memberOf(id string) uuid.UUID {
	one := r.people.find(id)
	if one == nil || one.member == nil {
		return uuid.Nil
	}
	return *one.member
}

// draft is a message as it will be stored, with who began the thread it belongs to, for the case that the beginning is
// missing.
type draft struct {
	chat.ImportedMessage
	began uuid.UUID
}

// drafts returns what a message of the export becomes: one message, or several in a row if it is longer than one can be.
// ok is false for one that cannot be stored.
func (r *writer) drafts(channel channelRow, message slack.Message) (drafts []draft, ok bool) {
	id := func(at slack.Timestamp, part int) uuid.UUID {
		return messageID(r.args.ImportID, channel.SourceID, at, part)
	}
	author := r.memberOf(message.Author.ID)
	if message.Gone {
		if author != uuid.Nil {
			drafts = append(drafts, draft{ImportedMessage: chat.ImportedMessage{ID: id(message.At, 0), AuthorID: author, At: message.At.Time(), Gone: true}})
		}
		return drafts, true
	}
	if author == uuid.Nil {
		return nil, false
	}
	var fields validate.Fields
	// Only the length may be too much here, and that is what the parts are for.
	body := fields.Text("body", r.render(message.Text), 1, math.MaxInt)
	if fields.Err() != nil {
		return nil, false
	}
	parts := slack.Split(body, chat.MaxMessageLength, maxParts)
	if len(parts) == 0 || len(parts) > maxParts {
		return nil, false
	}
	for i, part := range parts {
		one := draft{began: author, ImportedMessage: chat.ImportedMessage{
			ID: id(message.At, i), AuthorID: author, At: message.At.Time(), Body: part, Action: message.Action, Broadcast: message.Broadcast,
		}}
		if message.Edited {
			edited := message.EditedAt
			one.EditedAt = &edited
		}
		if message.Thread != 0 {
			root := id(message.Thread, 0)
			one.RootID = &root
			if began := r.memberOf(message.ThreadAuthor); began != uuid.Nil {
				one.began = began
			}
		}
		drafts = append(drafts, one)
	}
	for _, reaction := range message.Reactions {
		for _, by := range reaction.By {
			if member := r.memberOf(by); member != uuid.Nil {
				drafts[0].Reactions = append(drafts[0].Reactions, chat.ImportedReaction{MemberID: member, Emoji: reaction.Emoji})
			}
		}
	}
	return drafts, true
}

// render returns a text as Markdown, with a token for whoever is a member here and for the channels of this import.
func (r *writer) render(text slack.Text) string {
	tokens := named(text)
	return text.Render(maxBody, func(mention slack.Mention) (token, name string) {
		if mention.Kind == slack.MentionChannel {
			channel, known := r.channels[mention.ID]
			if known && channel.Chosen && channel.ConversationID != nil && tokens[mention.ID] {
				token = "<#" + channel.ConversationID.String() + ">"
			}
			return token, nameOf(cmp.Or(channel.Name, channel.SourceName), mention.Name, mention.ID)
		}
		if member := r.memberOf(mention.ID); member != uuid.Nil && tokens[mention.ID] {
			token = "<@" + member.String() + ">"
		}
		if one := r.people.find(mention.ID); one != nil {
			return token, one.name
		}
		return token, nameOf("", mention.Name, mention.ID)
	})
}

// withRoots returns the messages in the order they are stored: a reply stands behind the message that begins its thread.
// Where the export has that one no more, a deleted message takes its place.
func withRoots(ctx context.Context, scope *tenant.Scope, drafts []draft) ([]chat.ImportedMessage, error) {
	// began has, for each message that is known, the one that begins its thread, or itself.
	began := map[uuid.UUID]uuid.UUID{}
	var asked []uuid.UUID
	for _, one := range drafts {
		if one.RootID != nil {
			asked = append(asked, *one.RootID)
		}
	}
	if len(asked) > 0 {
		stored, err := scope.Queries.ListMessagesAmong(ctx, dbgen.ListMessagesAmongParams{SpaceID: scope.Space.ID, Ids: asked})
		if err != nil {
			return nil, fmt.Errorf("look for threads: %w", err)
		}
		for _, message := range stored {
			began[message.ID] = message.ID
			if message.ThreadRootID != nil {
				began[message.ID] = *message.ThreadRootID
			}
		}
	}
	messages := make([]chat.ImportedMessage, 0, len(drafts))
	for _, one := range drafts {
		message := one.ImportedMessage
		if message.RootID == nil {
			began[message.ID] = message.ID
			messages = append(messages, message)
			continue
		}
		root, known := began[*message.RootID]
		if !known {
			root = *message.RootID
			began[root] = root
			messages = append(messages, chat.ImportedMessage{ID: root, AuthorID: one.began, At: message.At, Gone: true})
		}
		// An answer to an answer belongs to the thread of that one.
		message.RootID = &root
		began[message.ID] = root
		messages = append(messages, message)
	}
	return messages, nil
}

// finish lets the channels appear, all in one transaction, and with them ends the import.
func (w *StepWorker) finish(ctx context.Context, args StepArgs, at position, current dbgen.SpaceImport, chosen []channelRow) error {
	return w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, stepTimeout); err != nil {
			return err
		}
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := hold(ctx, scope, args.ImportID, statusImporting, at); err != nil {
			return err
		}
		// Whoever started the import may have left meanwhile; the channels then begin without a member.
		var owner *uuid.UUID
		starter, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: args.SpaceID, ID: current.CreatedBy})
		if err != nil {
			return fmt.Errorf("load who started the import: %w", err)
		}
		if starter.Status == "active" {
			owner = &starter.ID
		}
		published := make([]chat.PublishedChannel, len(chosen))
		named := dbgen.NameImportChannelsParams{SpaceID: args.SpaceID, ImportID: args.ImportID}
		for i, channel := range chosen {
			published[i] = chat.PublishedChannel{ID: *channel.ConversationID, Name: channel.Name, Archived: channel.Archived}
			named.Positions = append(named.Positions, channel.Position)
		}
		names, keep, err := chat.PublishImported(ctx, scope, published, owner)
		if err != nil {
			return err
		}
		named.Names = names
		if err := scope.Queries.NameImportChannels(ctx, named); err != nil {
			return fmt.Errorf("name channels of import: %w", err)
		}
		if err := scope.Queries.NoteImportResult(ctx, dbgen.NoteImportResultParams{SpaceID: args.SpaceID, ID: args.ImportID}); err != nil {
			return fmt.Errorf("note result of import: %w", err)
		}
		if err := scope.Queries.ForgetImportPins(ctx, dbgen.ForgetImportPinsParams{SpaceID: args.SpaceID, ImportID: args.ImportID}); err != nil {
			return fmt.Errorf("forget pins of import: %w", err)
		}
		// What the export says about people is of no use any more; what is left to know of them is with their stand-ins.
		if err := scope.Queries.DeleteImportPeople(ctx, dbgen.DeleteImportPeopleParams{SpaceID: args.SpaceID, ImportID: args.ImportID}); err != nil {
			return fmt.Errorf("delete people of import: %w", err)
		}
		if err := scope.Queries.DeleteImportChannels(ctx, dbgen.DeleteImportChannelsParams{SpaceID: args.SpaceID, ImportID: args.ImportID}); err != nil {
			return fmt.Errorf("delete channels that were not chosen: %w", err)
		}
		done, err := w.enter(ctx, scope, args.ImportID, statusDone, "")
		if err != nil {
			return err
		}
		if err := w.queueReport(ctx, scope, ReportArgs{ImportID: args.ImportID, KeptForever: keep}); err != nil {
			return err
		}
		shown, err := w.show(ctx, scope, done)
		if err != nil {
			return err
		}
		contents := shown[0].Contents
		data := map[string]any{
			"import": args.ImportID, "channels": contents.Channels, "messages": contents.Messages,
			"members": contents.Members, "standIns": contents.StandIns,
		}
		if keep {
			data["keptForever"] = true
		}
		return audit.Record(ctx, scope.Queries, args.SpaceID, audit.Event{
			Action: audit.ImportFinished, TargetType: audit.TargetSpace, Target: args.SpaceID, Data: data,
		})
	})
}
