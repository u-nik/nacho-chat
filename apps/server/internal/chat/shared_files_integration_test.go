//go:build integration

package chat_test

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"io"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// How the files of a message reach its copy in the other space of a shared channel (docs/specification.md 5.14) when the
// jobs that copy it get in each other's way. The way through the routes and the queue has its tests in internal/api.

// share links a channel of a space to a copy of it in another one and returns the copy. No worker runs: the test works
// every job itself.
func share(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, channel openapi.Conversation, other *apptest.Person, peer openapi.Space) openapi.Conversation {
	t.Helper()
	invitation, err := d.Chat.CreateChannelInvitation(t.Context(), who.Principal(), space.Id, channel.Id)
	if err != nil {
		t.Fatal(err)
	}
	_, token, _ := strings.Cut(*invitation.Url, "/channel-invitations/")
	accepted, err := d.Chat.AcceptChannelInvitation(t.Context(), other.Principal(), peer.Id, openapi.SharedChannelCreate{
		Token: token, Name: space.Slug + "-" + channel.Name, MemberIds: []uuid.UUID{},
	})
	if err != nil {
		t.Fatal(err)
	}
	err = chat.NewSharedStartWorker(d.Chat).Work(t.Context(), &river.Job[chat.SharedStartArgs]{Args: chat.SharedStartArgs{
		SpaceID: space.Id, ConversationID: channel.Id, PeerSpaceID: peer.Id, PeerConversationID: accepted.Conversation.Id, PeerSpaceName: peer.Name,
	}})
	if err != nil {
		t.Fatalf("link the channel: %v", err)
	}
	if d.Conversation(t, who, space, channel.Id).Shared == nil {
		t.Fatal("the channel is not shared")
	}
	return accepted.Conversation
}

// copyMessage works the job that copies a message into the other space once, over a store.
func copyMessage(t *testing.T, d *apptest.Domain, store chat.Store, space openapi.Space, message uuid.UUID) error {
	t.Helper()
	return chat.NewSharedMessageWorker(chat.NewService(d.Tenants, d.Jobs, d.Deps.Public, store)).Work(t.Context(),
		&river.Job[chat.SharedMessageArgs]{Args: chat.SharedMessageArgs{SpaceID: space.Id, MessageID: message}})
}

// heldStore holds the first copy of an object back until meanwhile has run.
type heldStore struct {
	chat.Store
	meanwhile func()
}

func (s *heldStore) Copy(ctx context.Context, from, to string) error {
	if meanwhile := s.meanwhile; meanwhile != nil {
		s.meanwhile = nil
		meanwhile()
	}
	return s.Store.Copy(ctx, from, to)
}

// object is the content that lies under a key of the object store.
func object(t *testing.T, d *apptest.Domain, key string) []byte {
	t.Helper()
	reader, err := d.Deps.Store.Open(t.Context(), key)
	if err != nil {
		t.Fatalf("open %s: %v", key, err)
	}
	defer func() { _ = reader.Close() }()
	content, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	return content
}

// sentPicture is a picture that ada sent into acme's channel, which globex shares: no job has copied the message, and the
// picture has no thumbnail yet.
type sentPicture struct {
	*apptest.Domain
	ada, eve     *apptest.Person
	acme, globex openapi.Space
	// there is globex's copy of the channel.
	there openapi.Conversation
	said  openapi.Message
	file  uuid.UUID
	key   string
}

func sendPicture(t *testing.T) *sentPicture {
	t.Helper()
	d := apptest.NewDomain(t)
	p := &sentPicture{Domain: d, ada: d.Person(t, "ada"), eve: d.Person(t, "eve")}
	p.acme, p.globex = d.Space(t, p.ada, "acme"), d.Space(t, p.eve, "globex")
	launch := d.Channel(t, p.ada, p.acme, "launch")
	p.there = share(t, d, p.ada, p.acme, launch, p.eve, p.globex)
	p.said = d.Say(t, p.ada, p.acme, launch.Id, "a picture")
	p.file, p.key = attach(t, d, p.acme, p.said, "picture.png", "image/png")
	var content bytes.Buffer
	if err := png.Encode(&content, image.NewNRGBA(image.Rect(0, 0, 40, 30))); err != nil {
		t.Fatal(err)
	}
	if err := d.Deps.Store.Put(t.Context(), p.key, "image/png", content.Bytes()); err != nil {
		t.Fatal(err)
	}
	return p
}

// recorded checks that a job has recorded the copy of the picture, without a thumbnail, and not attached it yet.
func (p *sentPicture) recorded(t *testing.T) {
	t.Helper()
	if n := p.Count(t, "select count(*) from files where space_id = $1 and original_id = $2 and message_id is null and thumbnail_key is null", p.globex.Id, p.file); n != 1 {
		t.Fatalf("%d copies are recorded without a thumbnail and not attached, want 1", n)
	}
}

// makeThumbnail works the job that makes the thumbnail of the picture.
func (p *sentPicture) makeThumbnail(t *testing.T) {
	t.Helper()
	err := chat.NewFileThumbnailWorker(p.Chat, nil).Work(t.Context(), &river.Job[chat.FileThumbnailArgs]{Args: chat.FileThumbnailArgs{SpaceID: p.acme.Id, FileID: p.file}})
	if err != nil {
		t.Fatalf("make the thumbnail: %v", err)
	}
}

// copied is the message as globex reads it.
func (p *sentPicture) copied(t *testing.T) openapi.Message {
	t.Helper()
	list, err := p.Chat.ListMessages(t.Context(), p.eve.Principal(), p.globex.Id, p.there.Id, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 {
		t.Fatalf("globex reads %+v, want the copy of the message alone", list.Items)
	}
	return list.Items[0]
}

// thumbnail is where the thumbnail of a file lies and the size its row counts for it.
func (p *sentPicture) thumbnail(t *testing.T, file uuid.UUID) (key string, size int) {
	t.Helper()
	if err := p.Owner(t).QueryRow(t.Context(), "select thumbnail_key, thumbnail_size from files where id = $1", file).Scan(&key, &size); err != nil {
		t.Fatal(err)
	}
	return key, size
}

// A picture reaches the other space with its thumbnail also when the thumbnail is made while the picture is being copied:
// the job that recorded the copy knows of none, and the one the thumbnail queued overtakes it and attaches the file.
func TestACopiedPictureGetsTheThumbnailMadeMeanwhile(t *testing.T) {
	t.Parallel()
	p := sendPicture(t)
	held := &heldStore{Store: p.Deps.Store, meanwhile: func() {
		p.recorded(t)
		p.makeThumbnail(t)
		if err := copyMessage(t, p.Domain, p.Deps.Store, p.acme, p.said.Id); err != nil {
			t.Fatalf("the job the thumbnail queued: %v", err)
		}
	}}
	if err := copyMessage(t, p.Domain, held, p.acme, p.said.Id); err != nil {
		t.Fatalf("the job that was held back: %v", err)
	}
	if held.meanwhile != nil {
		t.Fatal("the first job copied no object")
	}

	original := shown(t, p.Domain, p.ada, p.acme, p.said).Attachments[0]
	if original.Image == nil || original.Thumbnail == nil {
		t.Fatalf("the original has no thumbnail: %+v", original)
	}
	files := p.copied(t).Attachments
	if len(files) != 1 {
		t.Fatalf("the copy carries %+v, want the picture", files)
	}
	copied := files[0]
	if copied.Status != openapi.Released || copied.Image == nil || *copied.Image != *original.Image {
		t.Errorf("the copy is %+v, the original %+v", copied, original)
	}
	if copied.Thumbnail == nil || copied.Thumbnail.Width != original.Thumbnail.Width || copied.Thumbnail.Height != original.Thumbnail.Height {
		t.Fatalf("the thumbnail of the copy is %+v, that of the original %+v", copied.Thumbnail, original.Thumbnail)
	}
	originalKey, originalSize := p.thumbnail(t, p.file)
	copiedKey, copiedSize := p.thumbnail(t, copied.Id)
	if copiedKey == originalKey || copiedSize != originalSize || !bytes.Equal(object(t, p.Domain, copiedKey), object(t, p.Domain, originalKey)) {
		t.Errorf("the thumbnail of the copy lies at %s with %d bytes, that of the original at %s with %d", copiedKey, copiedSize, originalKey, originalSize)
	}
}

// A thumbnail made after the picture reached the other space follows it, and the copy of the message counts that as a
// change: whoever has it open there sees the thumbnail without reloading.
func TestAThumbnailFollowsAPictureThatWasCopiedBefore(t *testing.T) {
	t.Parallel()
	p := sendPicture(t)
	if err := copyMessage(t, p.Domain, p.Deps.Store, p.acme, p.said.Id); err != nil {
		t.Fatal(err)
	}
	before := p.copied(t)
	if len(before.Attachments) != 1 || before.Attachments[0].Thumbnail != nil {
		t.Fatalf("the copy carries %+v, want the picture without a thumbnail", before.Attachments)
	}
	p.makeThumbnail(t)
	if err := copyMessage(t, p.Domain, p.Deps.Store, p.acme, p.said.Id); err != nil {
		t.Fatalf("the job the thumbnail queued: %v", err)
	}
	after := p.copied(t)
	if len(after.Attachments) != 1 || after.Attachments[0].Id != before.Attachments[0].Id || after.Attachments[0].Thumbnail == nil {
		t.Errorf("the copy carries %+v, want the same picture with its thumbnail", after.Attachments)
	}
	if after.Revision <= before.Revision {
		t.Errorf("the copy is at revision %d, as before the thumbnail came", after.Revision)
	}
}

// A copy that is withdrawn while its objects are copied, as one that was recorded a day ago, does not join its message,
// which counts no change for it. Its row names the thumbnail all the same: that leads the cleanup to the object.
func TestACopyWithdrawnBeforeItsThumbnailArrivesChangesNothing(t *testing.T) {
	t.Parallel()
	p := sendPicture(t)
	if err := copyMessage(t, p.Domain, &failingStore{Store: p.Deps.Store, keys: []string{p.key}}, p.acme, p.said.Id); err == nil {
		t.Fatal("the first job copied the picture")
	}
	p.recorded(t)
	p.makeThumbnail(t)
	before := p.copied(t)
	held := &heldStore{Store: p.Deps.Store, meanwhile: func() {
		p.SQL(t, "update files set deleted_at = now() where space_id = $1 and original_id = $2", p.globex.Id, p.file)
	}}
	if err := copyMessage(t, p.Domain, held, p.acme, p.said.Id); err != nil {
		t.Fatalf("the job the thumbnail queued: %v", err)
	}
	if after := p.copied(t); after.Revision != before.Revision || len(after.Attachments) != 0 {
		t.Errorf("the copy went from revision %d to %d and carries %+v", before.Revision, after.Revision, after.Attachments)
	}
	var withdrawn uuid.UUID
	if err := p.Owner(t).QueryRow(t.Context(), "select id from files where space_id = $1 and original_id = $2", p.globex.Id, p.file).Scan(&withdrawn); err != nil {
		t.Fatal(err)
	}
	if key, size := p.thumbnail(t, withdrawn); size == 0 || len(object(t, p.Domain, key)) != size {
		t.Errorf("the row counts %d bytes for the thumbnail at %s", size, key)
	}
}
