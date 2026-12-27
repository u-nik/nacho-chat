package chat

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What an import writes (docs/specification.md 3.34, 5.16): channels nobody sees until all of them are finished, and
// messages that were said long ago. It stores them as sending stores a message, with the same sequence numbers, threads
// and rows in the search index, and leaves out everything a message sets in motion: nobody is notified, no bot and no
// workflow hears of it, no preview is loaded and no event goes out. internal/imports decides who may import and what a
// message says.

// ImportArchives is where the archives of a space lie in the object store, apart from its files: they do not count
// against its quota, no backup has them, and they are deleted for good as soon as nobody needs them.
func ImportArchives(spaceID uuid.UUID) string {
	return "imports/" + spaceID.String() + "/"
}

// ImportedReaction is an emoji of somebody on an imported message.
type ImportedReaction struct {
	MemberID uuid.UUID
	Emoji    string
}

// ImportedMessage is a message of a channel an import writes.
type ImportedMessage struct {
	// ID carries the time of the message, as every ID does. Writing the same message twice stores it once.
	ID       uuid.UUID
	AuthorID uuid.UUID
	At       time.Time
	Body     string
	// Action marks a message that says what its author does (/me).
	Action   bool
	EditedAt *time.Time
	// RootID is the message this one replies to, nil for one of the channel. It is one of an earlier batch or stands
	// before the reply in this one. Broadcast says that the reply also went to the channel.
	RootID    *uuid.UUID
	Broadcast bool
	// Gone marks a message that is not there anymore, for the replies to it: it shows as a deleted one.
	Gone      bool
	Reactions []ImportedReaction
}

// ImportedChannelName makes the name of a channel elsewhere one a channel here can have: in lower case, with a hyphen
// for what a name does not take.
func ImportedChannelName(name string) string {
	mapped := strings.Map(func(r rune) rune {
		if r = unicode.ToLower(r); unicode.Is(unicode.Ll, r) || unicode.Is(unicode.Lo, r) || unicode.Is(unicode.Nd, r) {
			return r
		}
		return '-'
	}, name)
	mapped = strings.Trim(shortened(strings.ToValidUTF8(mapped, ""), MaxChannelNameLength), "-")
	if !validChannelName(mapped) {
		return "slack"
	}
	return mapped
}

func shortened(value string, length int) string {
	if utf8.RuneCountInString(value) <= length {
		return value
	}
	return string([]rune(value)[:length])
}

// CheckChannelName checks a name somebody gives a channel of an import, as createChannel does.
func CheckChannelName(fields *validate.Fields, field, value string) string {
	return checkChannelName(fields, field, value)
}

// FreeChannelNames returns the names the channels of an import get, in the order of wanted: each its own, or with the
// ending -slack if the space or an earlier one of them has it, and with a number behind that if need be.
func FreeChannelNames(ctx context.Context, scope *tenant.Scope, wanted []string) ([]string, error) {
	used, err := TakenChannelNames(ctx, scope)
	if err != nil {
		return nil, err
	}
	return freeNames(wanted, used), nil
}

// freeNames is FreeChannelNames for a space that has the names in used. It adds the ones it gives away.
func freeNames(wanted []string, used map[string]bool) []string {
	names := make([]string, len(wanted))
	// Whoever wants a name that is free has it, whatever endings the others get.
	for i, name := range wanted {
		if !used[name] {
			names[i], used[name] = name, true
		}
	}
	// tries is how many endings of a name are taken: thousands of channels may want the same one, or long ones that are the
	// same once they are shortened for an ending.
	tries := map[string]int{}
	for i, name := range wanted {
		stem := shortened(name, stemLength)
		for try := 1; names[i] == ""; try = max(tries[stem], 1) + 1 {
			if next := withEnding(name, try); !used[next] {
				names[i], used[next] = next, true
			}
			if try > 1 {
				tries[stem] = try
			}
		}
	}
	return names
}

// stemLength is how many characters of a name every ending leaves, up to one with five digits.
const stemLength = MaxChannelNameLength - len("-slack-00000")

// withEnding returns the name with the ending -slack, and with a number behind it from the second try on.
func withEnding(name string, try int) string {
	ending := "-slack"
	if try > 1 {
		ending += "-" + strconv.Itoa(try)
	}
	return shortened(name, MaxChannelNameLength-len(ending)) + ending
}

// TakenChannelNames returns the names the channels of the space have.
func TakenChannelNames(ctx context.Context, scope *tenant.Scope) (map[string]bool, error) {
	names, err := scope.Queries.ListTakenChannelNames(ctx, scope.Space.ID)
	if err != nil {
		return nil, fmt.Errorf("look up names of channels: %w", err)
	}
	taken := make(map[string]bool, len(names))
	for _, name := range names {
		taken[name] = true
	}
	return taken, nil
}

// RoomForChannels reports whether the space may get that many channels more. The caller holds the lock of the space,
// and has to create the channels in the same transaction.
func RoomForChannels(ctx context.Context, scope *tenant.Scope, more int) (bool, error) {
	channels, err := scope.Queries.CountChannels(ctx, scope.Space.ID)
	if err != nil {
		return false, fmt.Errorf("count channels: %w", err)
	}
	return channels+int64(more) <= MaxChannelsPerSpace, nil
}

// ImportedChannel is a channel an import makes.
type ImportedChannel struct {
	ID          uuid.UUID
	Name        string
	Topic       string
	Description string
	CreatedAt   time.Time
}

// CreateImporting makes a channel that nobody sees until PublishImported.
func CreateImporting(ctx context.Context, scope *tenant.Scope, channel ImportedChannel) error {
	err := scope.Queries.CreateImportingConversation(ctx, dbgen.CreateImportingConversationParams{
		SpaceID: scope.Space.ID, ID: channel.ID, Name: channel.Name, CreatedAt: channel.CreatedAt,
		Topic:       shortened(validate.Shown(channel.Topic), MaxChannelTopicLength),
		Description: shortened(channel.Description, MaxChannelDescriptionLength),
	})
	if err != nil {
		return fmt.Errorf("create channel of import: %w", err)
	}
	return nil
}

// thread is what the first message of a thread knows of its replies.
type thread struct {
	replies int32
	lastAt  time.Time
	authors []uuid.UUID
}

func (t *thread) add(message ImportedMessage) {
	t.replies++
	if message.At.After(t.lastAt) {
		t.lastAt = message.At
	}
	// The newest five, each person once (NoteReply).
	authors := []uuid.UUID{message.AuthorID}
	for _, author := range t.authors {
		if author != message.AuthorID && len(authors) < 5 {
			authors = append(authors, author)
		}
	}
	t.authors = authors
}

func (t *thread) authorList() string {
	list := make([]string, len(t.authors))
	for i, author := range t.authors {
		list[i] = author.String()
	}
	return strings.Join(list, ",")
}

// StoreImported writes a batch of messages behind those the channel has, in the order they are given, and returns how
// many of them were not there yet. The caller holds the import, so that no other job writes to the channel.
func (s *Service) StoreImported(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, batch []ImportedMessage) (int, error) {
	spaceID := scope.Space.ID
	conversation, err := scope.Queries.LockImportingConversation(ctx, dbgen.LockImportingConversationParams{SpaceID: spaceID, ID: conversationID})
	if err != nil {
		return 0, fmt.Errorf("lock channel of import: %w", err)
	}
	ids := make([]uuid.UUID, len(batch))
	for i, message := range batch {
		ids[i] = message.ID
	}
	stored, err := scope.Queries.ListMessagesAmong(ctx, dbgen.ListMessagesAmongParams{SpaceID: spaceID, Ids: ids})
	if err != nil {
		return 0, fmt.Errorf("look for stored messages: %w", err)
	}
	known := make(map[uuid.UUID]bool, len(batch))
	for _, message := range stored {
		known[message.ID] = true
	}
	var fresh []ImportedMessage
	threads := map[uuid.UUID]*thread{}
	var before []uuid.UUID
	for _, message := range batch {
		if known[message.ID] {
			continue
		}
		known[message.ID] = true
		fresh = append(fresh, message)
		if message.RootID == nil {
			threads[message.ID] = &thread{}
		} else if threads[*message.RootID] == nil && !slices.Contains(before, *message.RootID) {
			before = append(before, *message.RootID)
		}
	}
	if len(fresh) == 0 {
		return 0, nil
	}
	if len(before) > 0 {
		roots, err := scope.Queries.LockImportedRoots(ctx, dbgen.LockImportedRootsParams{SpaceID: spaceID, Ids: before})
		if err != nil {
			return 0, fmt.Errorf("lock threads: %w", err)
		}
		if len(roots) != len(before) {
			return 0, fmt.Errorf("%d replies without the message they answer", len(before)-len(roots))
		}
		for _, root := range roots {
			known := &thread{replies: root.ReplyCount, authors: root.ReplyAuthors}
			if root.LastReplyAt != nil {
				known.lastAt = *root.LastReplyAt
			}
			threads[root.ID] = known
		}
	}

	rows := dbgen.CreateImportedMessagesParams{SpaceID: spaceID, ConversationID: conversationID}
	reactions := dbgen.AddImportedReactionsParams{SpaceID: spaceID}
	epoch := time.Unix(0, 0)
	last := conversation.LastSeq
	var searchable []dbgen.Message
	for _, message := range fresh {
		seq, place, root := int64(0), int64(0), uuid.Nil
		if message.RootID == nil {
			last++
			seq = last
		} else {
			root = *message.RootID
			threads[root].add(message)
			seq = int64(threads[root].replies)
			if message.Broadcast {
				last++
				place = last
			}
		}
		kind, edited, deleted := string(openapi.Text), epoch, epoch
		if message.Action {
			kind = string(openapi.Action)
		}
		if message.EditedAt != nil {
			edited = *message.EditedAt
		}
		if message.Gone {
			deleted = message.At
		} else {
			searchable = append(searchable, dbgen.Message{ID: message.ID, Body: message.Body})
		}
		rows.Ids = append(rows.Ids, message.ID)
		rows.Seqs = append(rows.Seqs, seq)
		rows.AuthorIds = append(rows.AuthorIds, message.AuthorID)
		rows.Bodies = append(rows.Bodies, message.Body)
		rows.Kinds = append(rows.Kinds, kind)
		rows.ThreadRootIds = append(rows.ThreadRootIds, root)
		rows.ConversationSeqs = append(rows.ConversationSeqs, place)
		rows.CreatedAts = append(rows.CreatedAts, message.At)
		rows.EditedAts = append(rows.EditedAts, edited)
		rows.DeletedAts = append(rows.DeletedAts, deleted)
		addReactions(&reactions, message)
	}
	for _, message := range fresh {
		// Only now do the threads that begin in this batch know all of it.
		known := threads[message.ID]
		if known == nil || known.replies == 0 {
			known = &thread{lastAt: epoch}
		}
		rows.ReplyCounts = append(rows.ReplyCounts, known.replies)
		rows.LastReplyAts = append(rows.LastReplyAts, known.lastAt)
		rows.ReplyAuthors = append(rows.ReplyAuthors, known.authorList())
	}
	if err := scope.Queries.CreateImportedMessages(ctx, rows); err != nil {
		return 0, fmt.Errorf("store messages: %w", err)
	}
	if len(before) > 0 {
		noted := dbgen.NoteImportedRepliesParams{SpaceID: spaceID, Ids: before}
		for _, id := range before {
			noted.ReplyCounts = append(noted.ReplyCounts, threads[id].replies)
			noted.LastReplyAts = append(noted.LastReplyAts, threads[id].lastAt)
			noted.ReplyAuthors = append(noted.ReplyAuthors, threads[id].authorList())
		}
		if err := scope.Queries.NoteImportedReplies(ctx, noted); err != nil {
			return 0, fmt.Errorf("note replies: %w", err)
		}
	}
	if len(reactions.Emoji) > 0 {
		if err := scope.Queries.AddImportedReactions(ctx, reactions); err != nil {
			return 0, fmt.Errorf("store reactions: %w", err)
		}
	}
	if err := s.index(ctx, scope, searchable...); err != nil {
		return 0, err
	}
	if err := scope.Queries.SetConversationSeq(ctx, dbgen.SetConversationSeqParams{SpaceID: spaceID, ID: conversationID, LastSeq: last}); err != nil {
		return 0, fmt.Errorf("note last message: %w", err)
	}
	return len(fresh), nil
}

// addReactions adds the reactions to a message, at most MaxReactionsPerMessage different ones. Nobody knows when they
// were given: they carry the time of the message.
func addReactions(rows *dbgen.AddImportedReactionsParams, message ImportedMessage) {
	kept := map[string]bool{}
	for _, reaction := range message.Reactions {
		key := validate.EmojiKey(reaction.Emoji)
		if !kept[key] && len(kept) == MaxReactionsPerMessage {
			continue
		}
		kept[key] = true
		rows.MessageIds = append(rows.MessageIds, message.ID)
		rows.Emoji = append(rows.Emoji, reaction.Emoji)
		rows.EmojiKeys = append(rows.EmojiKeys, key)
		rows.MemberIds = append(rows.MemberIds, reaction.MemberID)
		rows.MessageAuthorIds = append(rows.MessageAuthorIds, message.AuthorID)
		rows.CreatedAts = append(rows.CreatedAts, message.At)
	}
}

// MemberRefOf shows a member where an import names one.
func MemberRefOf(spaceID, id uuid.UUID, kind, name, status, role string, avatar *uuid.UUID) openapi.MemberRef {
	return memberRef(spaceID, id, kind, name, status, role, avatar, nil)
}

// ImportedPin is a pinned message of a channel an import writes.
type ImportedPin struct {
	MessageID uuid.UUID
	By        uuid.UUID
	At        time.Time
}

// PinImported pins messages of a channel an import writes, the newest pins as far as a conversation takes them.
func PinImported(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, pins []ImportedPin) error {
	pins = slices.Clone(pins)
	slices.SortStableFunc(pins, func(a, b ImportedPin) int { return b.At.Compare(a.At) })
	rows := dbgen.AddImportedPinsParams{SpaceID: scope.Space.ID, ConversationID: conversationID}
	for _, pin := range pins[:min(len(pins), MaxPinsPerConversation)] {
		rows.MessageIds = append(rows.MessageIds, pin.MessageID)
		rows.PinnedBy = append(rows.PinnedBy, pin.By)
		rows.PinnedAts = append(rows.PinnedAts, pin.At)
	}
	if err := scope.Queries.AddImportedPins(ctx, rows); err != nil {
		return fmt.Errorf("pin messages: %w", err)
	}
	return nil
}

// PublishedChannel is a channel of an import that is finished.
type PublishedChannel struct {
	ID       uuid.UUID
	Name     string
	Archived bool
}

// PublishImported lets the channels of an import appear, all at once, each under its name or the next one that is free
// (FreeChannelNames), and with owner as their only member if there is one. The caller holds the lock of the space. The
// space hears of it once, as of a list of channels that changed. It returns the names, in the order of channels.
//
// Their messages carry the times of long ago. If the space deletes what is older than a period, now or from a day on,
// that would take most of what was just imported within the hour, without the seven days every shorter period waits. So
// the channels get one of their own, "keep forever", until an owner sets another (docs/specification.md 3.34, 3.35); keep
// says whether they did.
func PublishImported(ctx context.Context, scope *tenant.Scope, channels []PublishedChannel, owner *uuid.UUID) (names []string, keep bool, err error) {
	spaceID := scope.Space.ID
	ids, wanted := make([]uuid.UUID, len(channels)), make([]string, len(channels))
	for i, channel := range channels {
		ids[i], wanted[i] = channel.ID, channel.Name
	}
	if _, err := scope.Queries.LockImportingConversations(ctx, dbgen.LockImportingConversationsParams{SpaceID: spaceID, Ids: ids}); err != nil {
		return nil, false, fmt.Errorf("lock channels of import: %w", err)
	}
	names, err = FreeChannelNames(ctx, scope, wanted)
	if err != nil {
		return nil, false, err
	}
	keep = retention.ChannelsOf(scope.Space).Days != nil
	for i, channel := range channels {
		conversation, err := scope.Queries.PublishConversation(ctx, dbgen.PublishConversationParams{
			SpaceID: spaceID, ID: channel.ID, Name: names[i], Archived: channel.Archived, KeepForever: keep,
		})
		if err != nil {
			return nil, false, fmt.Errorf("publish channel: %w", err)
		}
		if owner == nil {
			continue
		}
		if _, err := addMember(ctx, scope.Queries, &conversation, *owner); err != nil {
			return nil, false, err
		}
	}
	everyonesConversationsChanged(scope.Outbox, spaceID)
	return names, keep, nil
}

// DiscardImported removes the channels a cancelled import has written: as deleted ones, in jobs of their own.
func (s *Service) DiscardImported(ctx context.Context, scope *tenant.Scope, conversationIDs []uuid.UUID) error {
	for _, id := range slices.SortedFunc(slices.Values(conversationIDs), func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) }) {
		discarded, err := scope.Queries.DiscardConversation(ctx, dbgen.DiscardConversationParams{SpaceID: scope.Space.ID, ID: id})
		if err != nil {
			return fmt.Errorf("discard channel of import: %w", err)
		}
		if discarded == 0 {
			continue
		}
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, PurgeArgs{SpaceID: scope.Space.ID, ConversationID: id}, nil); err != nil {
			return fmt.Errorf("queue removal of channel: %w", err)
		}
	}
	return nil
}
