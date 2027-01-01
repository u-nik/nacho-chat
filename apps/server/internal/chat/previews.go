package chat

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/linkpreview"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Link previews (docs/specification.md 3.20).
const (
	// MaxPreviewsPerMessage is for how many links of a message worker fetches a preview.
	MaxPreviewsPerMessage = 3
	// QueuePreviews is the queue of the jobs that fetch previews: what waits for a slow site holds up no
	// other job.
	QueuePreviews = "previews"
	// MaxPreviewFetchesPerMinute is how many pages worker fetches for a Space in a minute.
	MaxPreviewFetchesPerMinute = 60
	// previewReuse is for how long the result of a fetch serves every preview of the same address in the
	// same Space. Never across Spaces: a shared result would tell one Space what another posted.
	previewReuse = 24 * time.Hour
	// maxPreviewPage and maxPreviewImage bound what worker reads of a page and of its picture.
	maxPreviewPage  = 1 << 20
	maxPreviewImage = 5 << 20
	// maxPreviewImageDecoded bounds what decoding the picture of a page may take (imaging.MakePreview):
	// ten megapixels at four bytes, plenty for the pictures pages name for previews.
	maxPreviewImageDecoded = 40_000_000
	previewImageWidth      = 720
	previewImageHeight     = 540
	linkPreviewTimeout     = time.Minute
	linkPreviewAttempts    = 5
	// claimLifetime is how long a job holds a waiting preview without being heard of: longer than a run.
	claimLifetime = 2 * linkPreviewTimeout

	statePending = "pending"
	stateReady   = "ready"
	stateEmpty   = "empty"
	stateRemoved = "removed"
)

// Fetcher calls addresses from users (outbound.Client).
type Fetcher interface {
	Get(ctx context.Context, request outbound.Request) (outbound.Answer, error)
}

// LinkPreviews switches link previews on for the installation. fetcher calls the pages; only worker has
// one, api notes which links of a message wait for their preview.
func (s *Service) LinkPreviews(fetcher Fetcher) {
	s.previews = true
	s.fetcher = fetcher
}

// LinkPreviewArgs fetches the previews of a message that wait for theirs. api inserts the job with the
// message, and again with an edit that brings new links.
type LinkPreviewArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
}

func (LinkPreviewArgs) Kind() string { return "link_preview" }

func (LinkPreviewArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueuePreviews, MaxAttempts: linkPreviewAttempts}
}

// notePreviews sets the previews of a message to the first links of its text. What it keeps stays as it is,
// removed ones included, at the place of its link now; what the text no longer has goes; a new link waits
// for worker, as long as the installation and the Space let it and the message came through no connected application:
// a preview calls the address, and a text that a model wrote could carry off what it read in one
// (docs/specification.md 3.30). carried is what the message says of another one it forwards, whose links come behind its
// own; the same holds for that one. fresh says that the message is new and has none yet. The caller holds the lock of the
// message.
func (s *Service) notePreviews(ctx context.Context, scope *tenant.Scope, message dbgen.Message, carried carriedText, fresh bool) error {
	links, own := s.linksOf(scope, message.Body, carried.body)
	if fresh && len(links) == 0 {
		return nil
	}
	var kept []dbgen.LinkPreview
	if !fresh {
		var err error
		kept, err = scope.Queries.TakePreviewsOfMessage(ctx, dbgen.TakePreviewsOfMessageParams{SpaceID: message.SpaceID, MessageID: message.ID})
		if err != nil {
			return fmt.Errorf("take previews: %w", err)
		}
	}
	allowed := s.previews && scope.Space.LinkPreviews && message.Via == nil
	waiting := false
	for position, link := range links {
		fetches := allowed && (position < own || carried.via == nil)
		row := dbgen.InsertPreviewParams{SpaceID: message.SpaceID, MessageID: message.ID, Position: int16(position), Url: link, State: statePending}
		found := false
		for i, preview := range kept {
			if preview.Url == link {
				// Everything stays, the job that holds a waiting one included.
				row = dbgen.InsertPreviewParams{
					SpaceID: message.SpaceID, MessageID: message.ID, Position: int16(position), Url: link,
					State: preview.State, Title: preview.Title, Description: preview.Description, SiteName: preview.SiteName,
					ImageKey: preview.ImageKey, ImageWidth: preview.ImageWidth, ImageHeight: preview.ImageHeight,
					FetchedAt: preview.FetchedAt, ClaimedBy: preview.ClaimedBy, ClaimedAt: preview.ClaimedAt,
				}
				kept = append(kept[:i], kept[i+1:]...)
				found = true
				break
			}
		}
		switch {
		case !found && !fetches:
			continue
		case !found:
			waiting = true
		case row.State == statePending && fetches:
			// Still waiting, perhaps for a job the queue gave up: the edit brings it another, which leaves it
			// alone while a job still holds it.
			waiting = true
		}
		if err := scope.Queries.InsertPreview(ctx, row); err != nil {
			return fmt.Errorf("store preview: %w", err)
		}
	}
	// What is left of the previews before belongs to links the text no longer has.
	var gone []string
	for _, preview := range kept {
		if preview.ImageKey != nil {
			gone = append(gone, *preview.ImageKey)
		}
	}
	if len(gone) > 0 {
		err := scope.Queries.NotePreviewImagesRemoved(ctx, dbgen.NotePreviewImagesRemovedParams{SpaceID: message.SpaceID, ObjectKeys: gone})
		if err != nil {
			return fmt.Errorf("note pictures of previews: %w", err)
		}
	}
	if waiting {
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, LinkPreviewArgs{SpaceID: message.SpaceID, MessageID: message.ID}, nil); err != nil {
			return fmt.Errorf("queue previews: %w", err)
		}
	}
	return nil
}

// linkPreviewsOf returns the previews of the given messages that have something to show.
// forwards is what they forward: the previews of a text that is gone with its original go with it, before a job has
// removed them (clearCopies). Which those are, their addresses say and not their places: what of a text is a link may have
// changed since, with the setting for formulas.
func (s *Service) linkPreviewsOf(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message, forwards map[uuid.UUID]dbgen.ListForwardsRow) (map[uuid.UUID][]openapi.LinkPreview, error) {
	ids := make([]uuid.UUID, len(messages))
	conversations := make(map[uuid.UUID]uuid.UUID, len(messages))
	own := map[uuid.UUID][]string{} // the links that stay, of the messages whose original is gone
	for i, message := range messages {
		ids[i] = message.ID
		conversations[message.ID] = message.ConversationID
		if forwards[message.ID].Gone {
			own[message.ID], _ = s.linksOf(scope, message.Body, "")
		}
	}
	rows, err := scope.Queries.ListShownPreviews(ctx, dbgen.ListShownPreviewsParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("load previews: %w", err)
	}
	found := map[uuid.UUID][]openapi.LinkPreview{}
	for _, row := range rows {
		if forwards[row.MessageID].Gone && !slices.Contains(own[row.MessageID], row.Url) {
			continue
		}
		found[row.MessageID] = append(found[row.MessageID], previewView(scope.Space.ID, conversations[row.MessageID], row))
	}
	return found, nil
}

func previewView(spaceID, conversationID uuid.UUID, preview dbgen.LinkPreview) openapi.LinkPreview {
	view := openapi.LinkPreview{
		Position:    int(preview.Position),
		Url:         preview.Url,
		Title:       preview.Title,
		Description: preview.Description,
		SiteName:    preview.SiteName,
	}
	if address, err := url.Parse(preview.Url); err == nil {
		view.Host = address.Hostname()
	}
	if preview.ImageKey != nil && preview.ImageWidth != nil && preview.ImageHeight != nil {
		view.Image = &openapi.LinkPreviewImage{
			Url:    urls.PreviewImage(spaceID.String(), conversationID.String(), preview.MessageID.String(), int(preview.Position), imageVersion(*preview.ImageKey)),
			Width:  int(*preview.ImageWidth),
			Height: int(*preview.ImageHeight),
		}
	}
	return view
}

// imageVersion names a picture in its address: the random name in its key.
func imageVersion(key string) string {
	name := path.Base(key)
	return strings.TrimSuffix(strings.TrimSuffix(name, previewSuffixJPEG), previewSuffixPNG)
}

// checkPosition checks the place of a preview a request names.
func checkPosition(position int) error {
	if position < 0 || position >= MaxPreviewsPerMessage {
		return invalidField("position", apierror.FieldInvalid)
	}
	return nil
}

// RemoveLinkPreview takes the preview of a link away from a message of one's own. It stays away, also when
// an edit keeps the link.
func (s *Service) RemoveLinkPreview(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, position int) (openapi.Message, error) {
	if err := checkPosition(position); err != nil {
		return openapi.Message{}, err
	}
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if message.DeletedAt != nil {
			return apierror.NotFound()
		}
		// The preview belongs to the text: whoever may edit it decides about it.
		if !scope.Member.CanEditMessage(message.AuthorID) {
			return apierror.Forbidden()
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if err := checkEditing(ctx, scope, conversation, message); err != nil {
			return err
		}
		preview, err := scope.Queries.GetPreview(ctx, dbgen.GetPreviewParams{SpaceID: spaceID, MessageID: messageID, Position: int16(position)})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load preview: %w", err)
		}
		if preview.State == stateRemoved {
			result, err = s.show(ctx, scope, message)
			return err
		}
		err = scope.Queries.MarkPreviewRemoved(ctx, dbgen.MarkPreviewRemovedParams{SpaceID: spaceID, MessageID: messageID, Position: int16(position)})
		if err != nil {
			return fmt.Errorf("remove preview: %w", err)
		}
		if preview.ImageKey != nil {
			err := scope.Queries.NotePreviewImagesRemoved(ctx, dbgen.NotePreviewImagesRemovedParams{SpaceID: spaceID, ObjectKeys: []string{*preview.ImageKey}})
			if err != nil {
				return fmt.Errorf("note picture of preview: %w", err)
			}
		}
		touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: messageID})
		if err != nil {
			return fmt.Errorf("count revision: %w", err)
		}
		if result, err = s.show(ctx, scope, touched); err != nil {
			return err
		}
		return s.emitMessage(ctx, scope, openapi.MessageUpdated, result, messageChange{})
	})
	return result, err
}

// LinkPreviewImage returns a signed address under which a browser loads the picture of a preview, and for
// how long the browser may keep the answer: as for the preview of a file (FileContent), after the check
// of who asks.
func (s *Service) LinkPreviewImage(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, position int) (string, time.Duration, error) {
	if err := checkPosition(position); err != nil {
		return "", 0, err
	}
	var address string
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if isNoRows(err) || (err == nil && message.DeletedAt != nil) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		preview, err := scope.Queries.GetPreview(ctx, dbgen.GetPreviewParams{SpaceID: spaceID, MessageID: messageID, Position: int16(position)})
		if isNoRows(err) || (err == nil && (preview.State != stateReady || preview.ImageKey == nil)) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load preview: %w", err)
		}
		if own, _ := s.linksOf(scope, message.Body, ""); !slices.Contains(own, preview.Url) {
			gone, err := scope.Queries.ForwardGone(ctx, dbgen.ForwardGoneParams{SpaceID: spaceID, MessageID: messageID})
			if err != nil && !isNoRows(err) {
				return fmt.Errorf("look for the original: %w", err)
			}
			if gone {
				return apierror.NotFound()
			}
		}
		// The picture was made by this server: its type is known and harmless.
		as := storage.Download{Name: "preview", ContentType: previewType(*preview.ImageKey), Inline: true}
		address = s.store.DownloadURL(*preview.ImageKey, as)
		return nil
	})
	return address, redirectLifetime, err
}

type LinkPreviewWorker struct {
	river.WorkerDefaults[LinkPreviewArgs]
	service *Service
}

func NewLinkPreviewWorker(service *Service) *LinkPreviewWorker {
	return &LinkPreviewWorker{service: service}
}

func (w *LinkPreviewWorker) Timeout(*river.Job[LinkPreviewArgs]) time.Duration {
	return linkPreviewTimeout
}

// previewResult is what becomes of a preview.
type previewResult struct {
	state                   string
	page                    linkpreview.Page
	imageKey                *string
	imageWidth, imageHeight *int32
	fetchedAt               *time.Time
	// stored says that this run stored the picture: its note in the list of pictures to remove goes once
	// the preview shows it.
	stored bool
}

// errBudgetSpent carries how long to wait until the Space may fetch again.
type errBudgetSpent struct {
	wait time.Duration
}

func (e *errBudgetSpent) Error() string {
	return "the space has fetched as many pages as a minute allows"
}

func (w *LinkPreviewWorker) Work(ctx context.Context, job *river.Job[LinkPreviewArgs]) error {
	args := job.Args
	var pending []dbgen.LinkPreview
	switchedOn := false
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		switchedOn = scope.Space.LinkPreviews && scope.Space.DeletedAt == nil
		// Another job for the same message, queued by an edit, leaves what this one holds alone: a page is
		// fetched once, and a result is not overwritten by a second, later one.
		now := w.service.now()
		stale := now.Add(-claimLifetime)
		var err error
		pending, err = scope.Queries.ClaimPendingPreviews(ctx, dbgen.ClaimPendingPreviewsParams{
			SpaceID: args.SpaceID, MessageID: args.MessageID, JobID: &job.ID, Now: &now, Stale: &stale,
		})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load previews: %w", err)
	}
	for _, preview := range pending {
		result := previewResult{state: stateEmpty}
		if switchedOn && w.service.previews && w.service.fetcher != nil {
			if result, err = w.resolve(ctx, args.SpaceID, preview.Url); err != nil {
				var spent *errBudgetSpent
				if errors.As(err, &spent) {
					// What was noted so far stays; the rest waits for the next minute of the Space.
					return river.JobSnooze(spent.wait)
				}
				return err
			}
		}
		if err := w.note(ctx, args, preview.Url, result); err != nil {
			return err
		}
	}
	// What another job holds is left to it; should that job be gone (given up by the queue, its pod
	// away), this one comes back when the hold runs out and takes over.
	var held *time.Time
	stale := w.service.now().Add(-claimLifetime)
	err = w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		held, err = scope.Queries.HeldPreviewSince(ctx, dbgen.HeldPreviewSinceParams{
			SpaceID: args.SpaceID, MessageID: args.MessageID, JobID: &job.ID, Stale: &stale,
		})
		if isNoRows(err) {
			return nil
		}
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("look for previews another job holds: %w", err)
	}
	if held != nil {
		return river.JobSnooze(max(held.Add(claimLifetime).Sub(w.service.now()), 0) + time.Second)
	}
	return nil
}

// resolve finds out what to show for an address: the result of a fetch in the same Space within the last
// day, or a new fetch, if the Space has not used up its minute.
func (w *LinkPreviewWorker) resolve(ctx context.Context, spaceID uuid.UUID, link string) (previewResult, error) {
	s := w.service
	now := s.now()
	var earlier *dbgen.LinkPreview
	var budget dbgen.SpendPreviewBudgetRow
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		earlier, budget = nil, dbgen.SpendPreviewBudgetRow{}
		since := now.Add(-previewReuse)
		found, err := scope.Queries.FindPreviewResult(ctx, dbgen.FindPreviewResultParams{SpaceID: spaceID, Url: link, Since: &since})
		if err == nil {
			earlier = &found
			return nil
		}
		if !isNoRows(err) {
			return fmt.Errorf("look for an earlier fetch: %w", err)
		}
		budget, err = scope.Queries.SpendPreviewBudget(ctx, dbgen.SpendPreviewBudgetParams{SpaceID: spaceID, Now: now, MinuteAgo: now.Add(-time.Minute)})
		if err != nil {
			return fmt.Errorf("count fetch: %w", err)
		}
		return nil
	})
	if err != nil {
		return previewResult{}, err
	}
	if earlier != nil {
		return previewResult{
			state:    earlier.State,
			page:     linkpreview.Page{Title: earlier.Title, Description: earlier.Description, SiteName: earlier.SiteName},
			imageKey: earlier.ImageKey, imageWidth: earlier.ImageWidth, imageHeight: earlier.ImageHeight,
			fetchedAt: earlier.FetchedAt,
		}, nil
	}
	if budget.Used > MaxPreviewFetchesPerMinute {
		return previewResult{}, &errBudgetSpent{wait: max(budget.WindowStart.Add(time.Minute).Sub(now), time.Second)}
	}
	return w.fetch(ctx, spaceID, link, now)
}

// fetch calls the page and its picture. What fails leaves the preview empty; it is not tried again within
// the day, like the result of any other fetch.
func (w *LinkPreviewWorker) fetch(ctx context.Context, spaceID uuid.UUID, link string, now time.Time) (previewResult, error) {
	result := previewResult{state: stateEmpty, fetchedAt: &now}
	page, ok := w.page(ctx, link)
	if !ok || page.Empty() {
		return result, nil
	}
	result.state, result.page = stateReady, page
	if page.Image != nil {
		if err := w.picture(ctx, spaceID, page.Image, &result); err != nil {
			return previewResult{}, err
		}
	}
	return result, nil
}

// page calls an address and reads what the page says about itself; false if there is nothing to read: the
// guard refused the address, the call failed (internal/outbound logs which) or the answer is no HTML.
func (w *LinkPreviewWorker) page(ctx context.Context, link string) (linkpreview.Page, bool) {
	address, err := url.Parse(link)
	if err != nil {
		return linkpreview.Page{}, false
	}
	answer, err := w.service.fetcher.Get(ctx, outbound.Request{
		Purpose: outbound.PurposeLinkPreview, URL: address,
		Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", Limit: maxPreviewPage, Cut: true,
	})
	if err != nil || (answer.MediaType != "text/html" && answer.MediaType != "application/xhtml+xml") {
		return linkpreview.Page{}, false
	}
	return linkpreview.Read(answer.Body, "text/html; charset="+answer.Charset, answer.URL), true
}

// image fetches the picture a page names and makes a preview of it, through the code that makes the
// previews of files with its bounds; false if there is none to be had.
func (w *LinkPreviewWorker) image(ctx context.Context, spaceID uuid.UUID, address *url.URL) (imaging.Preview, bool) {
	answer, err := w.service.fetcher.Get(ctx, outbound.Request{
		Purpose: outbound.PurposeLinkPreview, URL: address,
		Accept: "image/png,image/jpeg,image/gif,image/webp", Limit: maxPreviewImage,
	})
	if err != nil {
		return imaging.Preview{}, false
	}
	// What the picture is, the server reads from its bytes, not from what the site says.
	mediaType := mediaTypeOf(answer.Body)
	if !imaging.Inline(mediaType) {
		return imaging.Preview{}, false
	}
	preview, err := imaging.MakePreview(mediaType, answer.Body, previewImageWidth, previewImageHeight, maxPreviewImageDecoded)
	if err != nil {
		slog.InfoContext(ctx, "no picture for link preview", "spaceId", spaceID, "host", address.Hostname(), "reason", err.Error())
		return imaging.Preview{}, false
	}
	return preview, true
}

// picture stores the preview of the picture a page names. A picture that cannot be had leaves the preview
// without one; only a failing database or object storage is an error.
func (w *LinkPreviewWorker) picture(ctx context.Context, spaceID uuid.UUID, address *url.URL, result *previewResult) error {
	s := w.service
	preview, ok := w.image(ctx, spaceID, address)
	if !ok {
		return nil
	}
	key, err := previewImageKey(spaceID, preview.ContentType)
	if err != nil {
		return err
	}
	// Noted for removal before it is stored: should this run end before the preview shows it, the cleanup
	// still finds it.
	err = s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		return scope.Queries.NotePreviewImagesRemoved(ctx, dbgen.NotePreviewImagesRemovedParams{SpaceID: spaceID, ObjectKeys: []string{key}})
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("note picture of preview: %w", err)
	}
	if err := s.store.Put(ctx, key, preview.ContentType, preview.Data); err != nil {
		return err
	}
	width, height := int32(preview.PreviewWidth), int32(preview.PreviewHeight)
	result.imageKey, result.imageWidth, result.imageHeight, result.stored = &key, &width, &height, true
	return nil
}

// previewImageKey is a place for the picture of a preview: under the prefix of its Space, with a name
// nobody can guess and the ending of its format.
func previewImageKey(spaceID uuid.UUID, contentType string) (string, error) {
	name := make([]byte, 16)
	if _, err := rand.Read(name); err != nil {
		return "", fmt.Errorf("draw object name: %w", err)
	}
	key := objectPrefix(spaceID) + "previews/" + hex.EncodeToString(name)
	if contentType == imaging.TypePNG {
		return key + previewSuffixPNG, nil
	}
	return key + previewSuffixJPEG, nil
}

// note stores what became of the previews of a message that wait for an address, and tells the
// conversation if one has something to show. The message is locked first, as an edit and a deletion lock
// it before its previews; a deleted message has no previews left to note.
func (w *LinkPreviewWorker) note(ctx context.Context, args LinkPreviewArgs, link string, result previewResult) error {
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		message, err := scope.Queries.LockMessageOfPreviews(ctx, dbgen.LockMessageOfPreviewsParams{SpaceID: args.SpaceID, ID: args.MessageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock message: %w", err)
		}
		noted, err := scope.Queries.NotePreview(ctx, dbgen.NotePreviewParams{
			SpaceID: args.SpaceID, MessageID: args.MessageID, Url: link, State: result.state,
			Title: result.page.Title, Description: result.page.Description, SiteName: result.page.SiteName,
			ImageKey: result.imageKey, ImageWidth: result.imageWidth, ImageHeight: result.imageHeight,
			FetchedAt: result.fetchedAt,
		})
		if err != nil {
			return fmt.Errorf("note preview: %w", err)
		}
		if noted == 0 {
			// Removed, edited away or deleted in the meantime: a stored picture stays noted for removal.
			return nil
		}
		if result.stored {
			err := scope.Queries.ForgetRemovedPreviewImages(ctx, dbgen.ForgetRemovedPreviewImagesParams{SpaceID: args.SpaceID, ObjectKeys: []string{*result.imageKey}})
			if err != nil {
				return fmt.Errorf("keep picture of preview: %w", err)
			}
		}
		if result.state != stateReady || message.DeletedAt != nil {
			return nil
		}
		touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: args.SpaceID, ID: args.MessageID})
		if err != nil {
			return fmt.Errorf("count revision: %w", err)
		}
		shown, err := w.service.show(ctx, scope, touched)
		if err != nil {
			return err
		}
		return w.service.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{})
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// removeRemovedPreviewImages removes the pictures of previews that were noted for removal before the
// given moment, unless a preview shows one again: previews of the same address share a picture for a day.
func (s *Service) removeRemovedPreviewImages(ctx context.Context, spaceID uuid.UUID, removedBefore time.Time) error {
	var images []dbgen.ListPreviewImagesToRemoveRow
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		var err error
		images, err = scope.Queries.ListPreviewImagesToRemove(ctx, dbgen.ListPreviewImagesToRemoveParams{SpaceID: spaceID, RemovedBefore: removedBefore, MaxRows: fileCleanupBatch})
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("list pictures of previews to remove: %w", err)
	}
	if len(images) == 0 {
		return nil
	}
	keys := make([]string, 0, len(images))
	for _, image := range images {
		// One that a preview shows again is noted anew when that preview goes.
		if !image.InUse {
			if err := s.store.Delete(ctx, image.ObjectKey); err != nil {
				return err
			}
		}
		keys = append(keys, image.ObjectKey)
	}
	err = s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, fileCleanupLimit); err != nil {
			return err
		}
		return scope.Queries.ForgetPreviewImagesRemovedBefore(ctx, dbgen.ForgetPreviewImagesRemovedBeforeParams{SpaceID: spaceID, ObjectKeys: keys, RemovedBefore: removedBefore})
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err == nil {
		slog.InfoContext(ctx, "pictures of removed link previews deleted", "spaceId", spaceID, "count", len(keys))
	}
	return err
}
