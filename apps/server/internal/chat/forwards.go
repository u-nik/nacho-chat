package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/linkpreview"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A message can carry a copy of another one next to its text, which is then the comment of whoever forwards
// (docs/specification.md 3.32). The copy says what the original said at that moment, who wrote it and when. Where the
// original stands is no part of the copy: whether a reader learns it is decided every time somebody reads.

// forwarding is what a message that is about to be stored carries of another one.
type forwarding struct {
	// copied is the copy as it is stored, without the message that carries it.
	copied dbgen.CreateForwardParams
	// from is the message whose text and files the copy has: the original, or a message that forwards it.
	from uuid.UUID
	// original stands before the message that carries its copy in the order of the IDs (idAfter).
	original uuid.UUID
	files    []dbgen.File
}

// carriedText is the text a message forwards, and the application its author wrote it through; empty where nothing is
// forwarded.
type carriedText struct {
	body string
	via  *string
}

func (f *forwarding) text() carriedText {
	if f == nil {
		return carriedText{}
	}
	return carriedText{body: f.copied.Body, via: f.copied.Via}
}

// withheld is a file of an original that its copy names without having it.
type withheld struct {
	Name   string                     `json:"name"`
	Reason openapi.WithheldFileReason `json:"reason"`
}

// lineUpForForward returns the files a message has, of which forwarding it makes copies. If it has any, the caller lines
// up behind the quota: that comes before every lock (AGENTS.md), so it is asked before anybody knows whether the message
// can be forwarded at all.
func lineUpForForward(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) ([]uuid.UUID, error) {
	files, err := scope.Queries.ListAttachments(ctx, dbgen.ListAttachmentsParams{SpaceID: scope.Space.ID, MessageIds: []uuid.UUID{messageID}})
	if err != nil {
		return nil, fmt.Errorf("load files to forward: %w", err)
	}
	if len(files) == 0 {
		return nil, nil
	}
	if err := scope.Queries.LockFileQuota(ctx, scope.Space.ID.String()); err != nil {
		return nil, fmt.Errorf("line up for the quota: %w", err)
	}
	ids := make([]uuid.UUID, len(files))
	for i, file := range files {
		ids[i] = file.ID
	}
	return ids, nil
}

// takeForward reads what forwarding a message takes along, with the rights of the acting member. A message that cannot be
// read there is as good as not there, and so is a deleted one. Of a message that forwards another one itself, its comment
// is forwarded; without one, what it forwards, so that a copy never holds another. The original is held until the
// transaction ends. counted are its files the caller has lined up for (lineUpForForward).
func (s *Service) takeForward(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, counted []uuid.UUID) (*forwarding, error) {
	spaceID := scope.Space.ID
	source, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: spaceID, ID: messageID})
	if isNoRows(err) {
		return nil, apierror.NotFound()
	}
	if err != nil {
		return nil, fmt.Errorf("load message to forward: %w", err)
	}
	if _, err := readable(ctx, scope, source.ConversationID); err != nil {
		var refused *apierror.Error
		if errors.As(err, &refused) {
			// Whoever does not read the conversation learns nothing about its messages, not even that they exist.
			return nil, apierror.NotFound()
		}
		return nil, err
	}
	carried, err := forwardOf(ctx, scope, messageID)
	if err != nil {
		return nil, err
	}
	held := []uuid.UUID{messageID}
	if carried != nil && carried.OriginalID != nil {
		held = append(held, *carried.OriginalID)
	}
	rows, err := scope.Queries.HoldOriginals(ctx, dbgen.HoldOriginalsParams{SpaceID: spaceID, Ids: held})
	if err != nil {
		return nil, fmt.Errorf("hold message to forward: %w", err)
	}
	at := slices.IndexFunc(rows, func(row dbgen.Message) bool { return row.ID == messageID })
	if at < 0 || rows[at].DeletedAt != nil {
		return nil, apierror.NotFound()
	}
	source = rows[at]
	if source.Kind == string(openapi.CallEntry) {
		return nil, invalidField("forward", apierror.FieldInvalid)
	}
	taken := &forwarding{
		copied: dbgen.CreateForwardParams{
			SpaceID: spaceID, OriginalID: &source.ID, OriginalConversationID: &source.ConversationID, AuthorID: &source.AuthorID,
			Kind: source.Kind, Body: source.Body, SaidAt: source.CreatedAt,
			LabelName: source.LabelName, LabelEmoji: source.LabelEmoji, Via: source.Via,
		},
		from: source.ID, original: source.ID,
	}
	missing := []withheld{}
	switch {
	case carried == nil:
		if missing, err = taken.takeFiles(ctx, scope, counted, missing); err != nil {
			return nil, err
		}
	case source.Body == "":
		if carried, missing, err = passedOn(ctx, scope, messageID); err != nil {
			return nil, err
		}
		taken.copied.Kind, taken.copied.Body, taken.copied.SaidAt = carried.Kind, carried.Body, carried.SaidAt
		taken.copied.AuthorID, taken.copied.AuthorName, taken.copied.AuthorAccountID = carried.AuthorID, carried.AuthorName, carried.AuthorAccountID
		taken.copied.LabelName, taken.copied.LabelEmoji, taken.copied.Via = carried.LabelName, carried.LabelEmoji, carried.Via
		if carried.OriginalID != nil {
			taken.copied.OriginalID, taken.copied.OriginalConversationID = carried.OriginalID, carried.OriginalConversationID
			taken.original = *carried.OriginalID
		}
		if missing, err = taken.takeFiles(ctx, scope, counted, missing); err != nil {
			return nil, err
		}
	}
	if taken.copied.Body == "" && len(taken.files) == 0 && len(missing) == 0 {
		return nil, invalidField("forward", apierror.FieldInvalid)
	}
	if taken.copied.Withheld, err = json.Marshal(missing); err != nil {
		return nil, fmt.Errorf("write files left out: %w", err)
	}
	return taken, s.roomFor(ctx, scope, taken.files)
}

// passedOn returns what a message without a comment forwards, to be forwarded once more, with the files it names. The
// caller holds the message and the original. If the original is gone, there is nothing to forward.
func passedOn(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (*dbgen.MessageForward, []withheld, error) {
	gone, err := scope.Queries.ForwardGone(ctx, dbgen.ForwardGoneParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if isNoRows(err) || (err == nil && gone) {
		return nil, nil, invalidField("forward", apierror.FieldInvalid)
	}
	if err != nil {
		return nil, nil, fmt.Errorf("look for the original: %w", err)
	}
	carried, err := forwardOf(ctx, scope, messageID)
	if err != nil {
		return nil, nil, err
	}
	if carried == nil {
		return nil, nil, invalidField("forward", apierror.FieldInvalid)
	}
	missing, err := withheldOf(*carried)
	return carried, missing, err
}

// takeFiles takes the files along that everybody may fetch. One that is still being scanned or was blocked is only named,
// and so is one that came to the message after the caller lined up for its files: nothing has counted it.
func (f *forwarding) takeFiles(ctx context.Context, scope *tenant.Scope, counted []uuid.UUID, missing []withheld) ([]withheld, error) {
	files, err := scope.Queries.ListAttachments(ctx, dbgen.ListAttachmentsParams{SpaceID: scope.Space.ID, MessageIds: []uuid.UUID{f.from}})
	if err != nil {
		return nil, fmt.Errorf("load files to forward: %w", err)
	}
	for _, file := range files {
		// A file that a forwarded message brought was cleared before, and only waits for its content.
		cleared := file.Status == fileReleased || (file.Status == fileUploading && file.OriginalID != nil)
		switch {
		case cleared && slices.Contains(counted, file.ID):
			f.files = append(f.files, file)
		case file.Status == fileBlocked:
			missing = append(missing, withheld{Name: file.Name, Reason: openapi.WithheldBlocked})
		default:
			missing = append(missing, withheld{Name: file.Name, Reason: openapi.WithheldScanning})
		}
	}
	return missing, nil
}

// roomFor refuses files the quota of the space or what it may occupy has no room for, as CreateFile does for one. The
// caller has lined up behind both.
func (s *Service) roomFor(ctx context.Context, scope *tenant.Scope, files []dbgen.File) error {
	if len(files) == 0 {
		return nil
	}
	taken, err := StorageOf(ctx, scope, s.now())
	if err != nil {
		return err
	}
	var size, thumbnails int64
	for _, file := range files {
		size += file.Size
		if file.ThumbnailSize != nil {
			thumbnails += *file.ThumbnailSize
		}
	}
	if taken.Used+size > taken.Quota {
		return apierror.LimitReached("the files of the space have reached its quota")
	}
	if taken.Occupied+size+thumbnails > taken.Limit {
		return apierror.StorageOccupied()
	}
	return nil
}

// storeForward stores what a message that was just stored carries of another one. Its files belong to the message from
// now on; a job copies their content (ForwardFilesWorker).
func (s *Service) storeForward(ctx context.Context, scope *tenant.Scope, message dbgen.Message, taken *forwarding) error {
	copied := taken.copied
	copied.MessageID = message.ID
	if _, err := scope.Queries.CreateForward(ctx, copied); err != nil {
		return fmt.Errorf("store copy of forwarded message: %w", err)
	}
	if ids := tokenIDs(customEmojiToken, copied.Body); len(ids) > 0 {
		err := scope.Queries.CopyCustomEmojiUses(ctx, dbgen.CopyCustomEmojiUsesParams{
			SpaceID: message.SpaceID, MessageID: message.ID, OriginalID: taken.from, Ids: ids,
		})
		if err != nil {
			return fmt.Errorf("note emoji of forwarded message: %w", err)
		}
	}
	if len(taken.files) == 0 {
		return nil
	}
	for i, file := range taken.files {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		key, err := newObjectKey(message.SpaceID)
		if err != nil {
			return err
		}
		original := file.ID
		if file.Status == fileUploading {
			// Its own content is still on the way: this one is copied from where that comes from.
			original = *file.OriginalID
		}
		position := int32(i + 1)
		err = scope.Queries.CreateForwardedFile(ctx, dbgen.CreateForwardedFileParams{
			SpaceID: message.SpaceID, ID: id, ConversationID: &message.ConversationID, UploaderID: scope.Member.ID, Name: file.Name,
			Size: file.Size, MediaType: file.MediaType, ObjectKey: key, Unscanned: file.Unscanned, Width: file.Width, Height: file.Height,
			ThumbnailSize: file.ThumbnailSize, DurationMs: file.DurationMs, VideoWidth: file.VideoWidth, VideoHeight: file.VideoHeight,
			OriginalID: &original, MessageID: &message.ID, Position: &position,
		})
		if err != nil {
			return fmt.Errorf("store forwarded file: %w", err)
		}
	}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, ForwardFilesArgs{SpaceID: message.SpaceID, MessageID: message.ID}, nil); err != nil {
		return fmt.Errorf("queue copy of forwarded files: %w", err)
	}
	return nil
}

// idAfter returns id, or, if it does not stand behind other in the order of the IDs, one that does. The message that
// carries a copy always stands behind the original: whoever deletes that locks both in this order, as everybody does.
// The IDs carry the time they were drawn at, so only a pod whose clock is behind draws one that does not.
func idAfter(id, other uuid.UUID) uuid.UUID {
	if slices.Compare(id[:], other[:]) > 0 {
		return id
	}
	var at uint64
	for _, part := range other[:6] {
		at = at<<8 | uint64(part)
	}
	at++
	for i := range 6 {
		id[i] = byte(at >> (8 * (5 - i)))
	}
	return id
}

// forwardOf returns what a message carries of another one, nil if it forwards nothing.
func forwardOf(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (*dbgen.MessageForward, error) {
	carried, err := scope.Queries.GetForward(ctx, dbgen.GetForwardParams{SpaceID: scope.Space.ID, MessageID: messageID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load what a message forwards: %w", err)
	}
	return &carried, nil
}

// forwardedText is the text a message forwards.
func forwardedText(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (carriedText, error) {
	carried, err := forwardOf(ctx, scope, messageID)
	if err != nil || carried == nil {
		return carriedText{}, err
	}
	return carriedText{body: carried.Body, via: carried.Via}, nil
}

func withheldOf(carried dbgen.MessageForward) ([]withheld, error) {
	missing := []withheld{}
	if err := json.Unmarshal(carried.Withheld, &missing); err != nil {
		return nil, fmt.Errorf("read files left out: %w", err)
	}
	return missing, nil
}

// forwardsIn returns what the given messages forward, as the acting member may know it, by message. One that is deleted
// forwards nothing any more, whatever a pod of the previous release left behind.
func forwardsIn(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) (map[uuid.UUID]dbgen.ListForwardsRow, error) {
	ids := make([]uuid.UUID, 0, len(messages))
	for _, message := range messages {
		if message.DeletedAt == nil {
			ids = append(ids, message.ID)
		}
	}
	found := map[uuid.UUID]dbgen.ListForwardsRow{}
	if len(ids) == 0 {
		return found, nil
	}
	rows, err := scope.Queries.ListForwards(ctx, dbgen.ListForwardsParams{SpaceID: scope.Space.ID, MessageIds: ids, ReaderID: scope.Member.ID})
	if err != nil {
		return nil, fmt.Errorf("load what messages forward: %w", err)
	}
	for _, row := range rows {
		if row.Gone {
			// The original is gone, perhaps a moment ago, and the job that clears its copies is on its way.
			row.MessageForward.Body = ""
		}
		found[row.MessageForward.MessageID] = row
	}
	return found, nil
}

// forwardedEmoji returns the emoji of the space in what messages forward, by message.
func forwardedEmoji(ctx context.Context, scope *tenant.Scope, forwards map[uuid.UUID]dbgen.ListForwardsRow) (map[uuid.UUID][]openapi.CustomEmojiRef, error) {
	texts := make([]dbgen.Message, 0, len(forwards))
	for id, row := range forwards {
		texts = append(texts, dbgen.Message{ID: id, Body: row.MessageForward.Body})
	}
	return customEmojiRefs(ctx, scope, texts, nil)
}

// forwardView shows what a message forwards. members and groups are those the reader may see named, attachments the files
// of the message, emoji those of the forwarded text.
func (s *Service) forwardView(scope *tenant.Scope, row dbgen.ListForwardsRow, members map[uuid.UUID]openapi.MemberRef, seen map[uuid.UUID]bool, groups map[uuid.UUID]openapi.GroupRef, attachments []openapi.File, emoji []openapi.CustomEmojiRef) (*openapi.ForwardedMessage, error) {
	carried := row.MessageForward
	view := &openapi.ForwardedMessage{
		Kind: openapi.MessageKind(carried.Kind), Body: carried.Body, Mentions: []openapi.MemberRef{}, GroupMentions: []openapi.GroupRef{},
		CustomEmoji: []openapi.CustomEmojiRef{}, Attachments: []openapi.File{}, Withheld: []openapi.WithheldFile{}, CreatedAt: carried.SaidAt,
		OriginalDeleted: row.Gone,
	}
	if carried.AuthorID != nil {
		author := members[*carried.AuthorID]
		view.Author, view.AuthorName = &author, author.Name
	} else if carried.AuthorName != nil {
		view.AuthorName = *carried.AuthorName
	}
	if row.Gone {
		return view, nil
	}
	view.Via = carried.Via
	if carried.LabelName != nil || carried.LabelEmoji != nil {
		view.Label = &openapi.MessageLabel{Name: carried.LabelName, Emoji: carried.LabelEmoji}
	}
	named := mentionsIn(carried.Body)
	for _, id := range named.members {
		if member, ok := members[id]; ok && seen[id] {
			view.Mentions = append(view.Mentions, member)
		}
	}
	for _, id := range named.groups {
		if group, ok := groups[id]; ok {
			view.GroupMentions = append(view.GroupMentions, group)
		}
	}
	if emoji != nil {
		view.CustomEmoji = emoji
	}
	if attachments != nil {
		view.Attachments = attachments
	}
	missing, err := withheldOf(carried)
	if err != nil {
		return nil, err
	}
	for _, file := range missing {
		view.Withheld = append(view.Withheld, openapi.WithheldFile{Name: file.Name, Reason: file.Reason})
	}
	place := openapi.ForwardPlacePrivate
	switch {
	case carried.AuthorID == nil:
		place = openapi.ForwardPlaceOtherSpace
	case row.OriginKind != nil && *row.OriginKind == kindPublic:
		place = openapi.ForwardPlaceChannel
	}
	view.Place = &place
	if row.Reads {
		view.Origin = &openapi.ForwardOrigin{
			ConversationId: *carried.OriginalConversationID, MessageId: *carried.OriginalID,
			Permalink: s.public.Message(scope.Space.Slug, carried.OriginalConversationID.String(), carried.OriginalID.String()),
		}
	}
	return view, nil
}

// said is what a message says where only a line of it fits: its text and files, or those of the message it forwards
// without a comment.
func said(message openapi.Message) openapi.Message {
	if message.Body != "" || message.Forwarded == nil {
		return message
	}
	forwarded := message.Forwarded
	message.Kind, message.Body = forwarded.Kind, forwarded.Body
	message.Mentions, message.GroupMentions = forwarded.Mentions, forwarded.GroupMentions
	message.CustomEmoji, message.Attachments = &forwarded.CustomEmoji, forwarded.Attachments
	return message
}

// linksOf returns the links of a message a preview is made of: the first ones of its text, then of what it forwards. own
// is how many are of its text.
func (s *Service) linksOf(scope *tenant.Scope, text, forwarded string) (links []string, own int) {
	links = linkpreview.Links(text, scope.Space.Formulas, s.public.Owns, MaxPreviewsPerMessage)
	own = len(links)
	if forwarded == "" {
		return links, own
	}
	for _, link := range linkpreview.Links(forwarded, scope.Space.Formulas, s.public.Owns, MaxPreviewsPerMessage) {
		if len(links) < MaxPreviewsPerMessage && !slices.Contains(links, link) {
			links = append(links, link)
		}
	}
	return links, own
}

// forwardsClearedAtOnce is how many copies go in the transaction that deletes their original. More, and those of a whole
// channel, are for a job (ForwardsClearWorker): until it comes by, nobody is shown them any more (ListForwards).
const forwardsClearedAtOnce = 10

// lockForwardsOf locks the messages that carry a copy of one that is being deleted, for clearing them in the same
// transaction (clearForwards). later says that there are too many for that, or that they have to wait: what a copy from
// another space changes is not copied on, but these messages may stand in other shared conversations.
func lockForwardsOf(ctx context.Context, scope *tenant.Scope, originalID uuid.UUID) (held []dbgen.Message, later bool, err error) {
	ids, err := scope.Queries.ListForwardsOf(ctx, dbgen.ListForwardsOfParams{
		SpaceID: scope.Space.ID, OriginalID: originalID, After: uuid.Nil, MaxRows: forwardsClearedAtOnce + 1,
	})
	if err != nil {
		return nil, false, fmt.Errorf("list copies of message: %w", err)
	}
	if len(ids) == 0 {
		return nil, false, nil
	}
	if len(ids) > forwardsClearedAtOnce || mirroring(ctx) {
		return nil, true, nil
	}
	held, err = scope.Queries.LockForwardingMessages(ctx, dbgen.LockForwardingMessagesParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return nil, false, fmt.Errorf("lock copies of message: %w", err)
	}
	return held, false, nil
}

// clearForwards takes the text out of what the given messages forward, whose locks the caller holds: the original is
// gone. It returns those it changed. The previews of their links (removePreviews), their files and the search index
// (announceForwards) are left to the caller, who does them after those of the original, in the order of locks.
func clearForwards(ctx context.Context, scope *tenant.Scope, held []dbgen.Message) ([]dbgen.Message, error) {
	var cleared []dbgen.Message
	for _, message := range held {
		if message.DeletedAt != nil {
			// Deleted by a pod that knows no copies.
			if err := scope.Queries.DeleteForward(ctx, dbgen.DeleteForwardParams{SpaceID: message.SpaceID, MessageID: message.ID}); err != nil {
				return nil, fmt.Errorf("remove copy with its message: %w", err)
			}
			continue
		}
		changed, err := scope.Queries.ClearForward(ctx, dbgen.ClearForwardParams{SpaceID: message.SpaceID, MessageID: message.ID})
		if err != nil {
			return nil, fmt.Errorf("clear copy: %w", err)
		}
		if changed == 0 {
			continue
		}
		touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: message.SpaceID, ID: message.ID})
		if err != nil {
			return nil, fmt.Errorf("count change of message: %w", err)
		}
		cleared = append(cleared, touched)
	}
	return cleared, nil
}

func idsOf(messages []dbgen.Message) []uuid.UUID {
	ids := make([]uuid.UUID, len(messages))
	for i, message := range messages {
		ids[i] = message.ID
	}
	return ids
}

// removePreviews takes away the previews of links that stood only in what was cleared, and all those of the messages in
// erased, which are deleted.
func (s *Service) removePreviews(ctx context.Context, scope *tenant.Scope, cleared []dbgen.Message, erased ...uuid.UUID) error {
	ids := append(idsOf(cleared), erased...)
	if len(ids) == 0 {
		return nil
	}
	// Never nil: an empty array must not be null.
	keptIDs, keptURLs := []uuid.UUID{}, []string{}
	for _, message := range cleared {
		links, _ := s.linksOf(scope, message.Body, "")
		for _, link := range links {
			keptIDs, keptURLs = append(keptIDs, message.ID), append(keptURLs, link)
		}
	}
	err := scope.Queries.RemovePreviewsExcept(ctx, dbgen.RemovePreviewsExceptParams{
		SpaceID: scope.Space.ID, MessageIds: ids, KeptIds: keptIDs, KeptUrls: keptURLs,
	})
	if err != nil {
		return fmt.Errorf("remove previews: %w", err)
	}
	return nil
}

// announceForwards puts messages whose copy of another one changed into the search index as they are now and tells their
// conversations.
func (s *Service) announceForwards(ctx context.Context, scope *tenant.Scope, changed []dbgen.Message) error {
	if len(changed) == 0 {
		return nil
	}
	if err := s.index(ctx, scope, changed...); err != nil {
		return err
	}
	views, err := s.present(ctx, scope, changed)
	if err != nil {
		return err
	}
	for i, view := range views {
		// For the bots there (3.26) it is whoever forwarded that changed the message: who deleted the original, somewhere
		// else, is nothing they learn.
		change := messageChange{occurred: tenant.MessageChanged, actor: changed[i].AuthorID}
		if err := s.emitMessage(ctx, scope, openapi.MessageUpdated, view, change); err != nil {
			return err
		}
	}
	return nil
}

// clearLater has a job clear the copies of a message or of a whole channel.
func (s *Service) clearLater(ctx context.Context, tx pgx.Tx, args ForwardsClearArgs) error {
	if _, err := s.jobs.InsertTx(ctx, tx, args, nil); err != nil {
		return fmt.Errorf("queue clearing of copies: %w", err)
	}
	return nil
}
