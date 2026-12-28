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

// A picture reaches the other space with its thumbnail also when the thumbnail is made while the picture is being copied:
// the job that recorded the copy knows of none, and the one the thumbnail queued overtakes it and attaches the file.
func TestACopiedPictureGetsTheThumbnailMadeMeanwhile(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, eve := d.Person(t, "ada"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	launch := d.Channel(t, ada, acme, "launch")
	there := share(t, d, ada, acme, launch, eve, globex)

	said := d.Say(t, ada, acme, launch.Id, "a picture")
	picture, key := attach(t, d, acme, said, "picture.png", "image/png")
	var content bytes.Buffer
	if err := png.Encode(&content, image.NewNRGBA(image.Rect(0, 0, 40, 30))); err != nil {
		t.Fatal(err)
	}
	if err := d.Deps.Store.Put(t.Context(), key, "image/png", content.Bytes()); err != nil {
		t.Fatal(err)
	}

	held := &heldStore{Store: d.Deps.Store, meanwhile: func() {
		if n := d.Count(t, "select count(*) from files where space_id = $1 and original_id = $2 and message_id is null and thumbnail_key is null", globex.Id, picture); n != 1 {
			t.Fatalf("%d copies are recorded without a thumbnail and not attached, want 1", n)
		}
		err := chat.NewFileThumbnailWorker(d.Chat, nil).Work(t.Context(), &river.Job[chat.FileThumbnailArgs]{Args: chat.FileThumbnailArgs{SpaceID: acme.Id, FileID: picture}})
		if err != nil {
			t.Fatalf("make the thumbnail: %v", err)
		}
		if err := copyMessage(t, d, d.Deps.Store, acme, said.Id); err != nil {
			t.Fatalf("the job the thumbnail queued: %v", err)
		}
	}}
	if err := copyMessage(t, d, held, acme, said.Id); err != nil {
		t.Fatalf("the job that was held back: %v", err)
	}
	if held.meanwhile != nil {
		t.Fatal("the first job copied no object")
	}

	original := shown(t, d, ada, acme, said).Attachments[0]
	if original.Image == nil || original.Thumbnail == nil {
		t.Fatalf("the original has no thumbnail: %+v", original)
	}
	list, err := d.Chat.ListMessages(t.Context(), eve.Principal(), globex.Id, there.Id, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || len(list.Items[0].Attachments) != 1 {
		t.Fatalf("globex reads %+v, want the message with its picture", list.Items)
	}
	copied := list.Items[0].Attachments[0]
	if copied.Status != openapi.Released || copied.Image == nil || *copied.Image != *original.Image {
		t.Errorf("the copy is %+v, the original %+v", copied, original)
	}
	if copied.Thumbnail == nil || copied.Thumbnail.Width != original.Thumbnail.Width || copied.Thumbnail.Height != original.Thumbnail.Height {
		t.Fatalf("the thumbnail of the copy is %+v, that of the original %+v", copied.Thumbnail, original.Thumbnail)
	}

	thumbnail := func(file uuid.UUID) (key string, size int) {
		t.Helper()
		if err := d.Owner(t).QueryRow(t.Context(), "select thumbnail_key, thumbnail_size from files where id = $1", file).Scan(&key, &size); err != nil {
			t.Fatal(err)
		}
		return key, size
	}
	originalKey, originalSize := thumbnail(picture)
	copiedKey, copiedSize := thumbnail(copied.Id)
	if copiedKey == originalKey || copiedSize != originalSize || !bytes.Equal(object(t, d, copiedKey), object(t, d, originalKey)) {
		t.Errorf("the thumbnail of the copy lies at %s with %d bytes, that of the original at %s with %d", copiedKey, copiedSize, originalKey, originalSize)
	}
}
