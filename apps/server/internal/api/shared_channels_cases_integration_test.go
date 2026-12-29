//go:build integration

package api_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// heldScanner hands a file to the scanner of the test run only once the test closes release: until then every
// uploaded file stays in the scan, whatever its content.
type heldScanner struct {
	release chan struct{}
	scanner chat.Scanner
}

func (h heldScanner) Scan(ctx context.Context, r io.Reader) (clamav.Result, error) {
	select {
	case <-h.release:
	case <-ctx.Done():
		return clamav.Result{}, ctx.Err()
	}
	return h.scanner.Scan(ctx, r)
}

// holdScans puts a heldScanner in front of the scanner of the worker the test starts next and returns what releases
// it.
func (a *app) holdScans() chan struct{} {
	release := make(chan struct{})
	a.Scanner = heldScanner{release: release, scanner: a.Scanner}
	return release
}

// copyJobs counts the jobs queued to copy a message into the other space, in whatever state they are.
func (a *app) copyJobs(t *testing.T, message uuid.UUID) int {
	t.Helper()
	return a.count(t, "select count(*) from river.river_job where kind = $1 and args->>'messageId' = $2",
		chat.SharedMessageArgs{}.Kind(), message.String())
}

// copiesWorked waits until every job that copies the message into the other space has run.
func (a *app) copiesWorked(t *testing.T, message uuid.UUID) {
	t.Helper()
	eventually(t, "the copies of the message", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = $1 and args->>'messageId' = $2 and state <> 'completed'",
			chat.SharedMessageArgs{}.Kind(), message.String()) == 0
	})
}

// activeLinks counts the links of a space's conversations that have not ended.
func (a *app) activeLinks(t *testing.T, space openapi.Space) int {
	t.Helper()
	return a.count(t, "select count(*) from shared_conversations where space_id = $1 and ended_at is null", space.Id)
}

// attachmentNamed returns the file of a message by its name.
func attachmentNamed(t *testing.T, message openapi.Message, name string) openapi.File {
	t.Helper()
	for _, file := range message.Attachments {
		if file.Name == name {
			return file
		}
	}
	t.Fatalf("the message carries no file %s: %+v", name, message.Attachments)
	return openapi.File{}
}

// A file that the scan releases only after its message was copied reaches the copy then: the copy first comes
// without it, and gets it as a file of its own once the original is released.
func TestAFileReleasedAfterItsMessageWasCopiedReachesTheCopyThen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	release := a.holdScans()
	s := a.sharing(t)
	content := []byte("the plan for the launch")
	file := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", content)
	a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan, once it is checked", file.Id)

	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("the plan, once it is checked"))
	if len(copy.Attachments) != 0 {
		t.Errorf("the copy carries %+v while the original is being scanned", copy.Attachments)
	}
	if status := a.file(t, s.ada, s.acme, file.Id).Status; status != openapi.Scanning {
		t.Fatalf("the original is %s before the scan answers", status)
	}

	close(release)
	copy = a.copied(t, s.tim, s.globex, s.copy.Id, "the released file in globex", func(message openapi.Message) bool {
		return message.Id == copy.Id && len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
	})
	copied := copy.Attachments[0]
	if copied.Id == file.Id || copied.Name != "plan.txt" || copied.Size != int64(len(content)) {
		t.Fatalf("the copy carries %+v", copied)
	}
	if _, got := a.download(t, s.tim, filePath(s.globex, copied.Id, "/content")); string(got) != string(content) {
		t.Errorf("tim downloads %q from globex", got)
	}
}

// A file removed from a message of a shared channel goes from the copy as well: the copy keeps its other file, and
// nobody of the other space retrieves the removed one any more.
func TestAFileRemovedFromASharedMessageGoesFromTheCopy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	plan := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", []byte("the plan for the launch"))
	notes := a.upload(t, s.ada, s.acme, s.launch.Id, "notes.txt", []byte("notes on the plan"))
	a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan with notes", plan.Id, notes.Id)
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "both files in globex", func(message openapi.Message) bool {
		return message.Body == "the plan with notes" && len(message.Attachments) == 2 &&
			message.Attachments[0].Status == openapi.Released && message.Attachments[1].Status == openapi.Released
	})
	notesCopy := attachmentNamed(t, copy, "notes.txt")
	planCopy := attachmentNamed(t, copy, "plan.txt")

	if got := a.call(t, s.ada, http.MethodDelete, filePath(s.acme, notes.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the file: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.tim, s.globex, s.copy.Id, "the removal in globex", func(message openapi.Message) bool {
		return message.Id == copy.Id && len(message.Attachments) == 1 && message.Attachments[0].Id == planCopy.Id
	})
	if got := a.call(t, s.tim, http.MethodGet, filePath(s.globex, notesCopy.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the removed file in globex: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from files where space_id = $1 and id = $2 and deleted_at is not null", s.globex.Id, notesCopy.Id); n != 1 {
		t.Error("the copy of the removed file is not deleted in globex")
	}
	if got := a.file(t, s.tim, s.globex, planCopy.Id); got.Status != openapi.Released {
		t.Errorf("the other file of the copy is %s", got.Status)
	}
}

// Several files of a copy change at once, whatever order the message has them in: two get the thumbnails that came after
// they were copied, and one goes.
func TestTheFilesOfACopyChangeTogether(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	first := a.upload(t, s.ada, s.acme, s.launch.Id, "first.png", pngOf(t, 40, 30))
	second := a.upload(t, s.ada, s.acme, s.launch.Id, "second.png", pngOf(t, 30, 40))
	notes := a.upload(t, s.ada, s.acme, s.launch.Id, "notes.txt", []byte("notes on both"))
	// One job copies all of them then, so that the IDs of the copies come in the order of the message.
	eventually(t, "the files released", func() bool {
		return a.count(t, "select count(*) from files where id = any($1) and status = 'released'", []uuid.UUID{first.Id, second.Id, notes.Id}) == 3
	})
	said := a.sayWith(t, s.ada, s.acme, s.launch.Id, "two pictures with notes", first.Id, second.Id, notes.Id)
	thumbnails := func() int {
		return a.count(t, "select count(*) from files where space_id = $1 and original_id = any($2) and message_id is not null and thumbnail_key is not null",
			s.globex.Id, []uuid.UUID{first.Id, second.Id})
	}
	eventually(t, "both thumbnails in globex", func() bool { return thumbnails() == 2 })
	a.copiesWorked(t, said.Id)

	// What a job finds that reads the message as it was copied before the thumbnails were made, with the last picture
	// first and the notes removed.
	a.sql(t, "update files set thumbnail_key = null, thumbnail_width = null, thumbnail_height = null where space_id = $1 and original_id = any($2)",
		s.globex.Id, []uuid.UUID{first.Id, second.Id})
	a.sql(t, "update files set position = 5 - position where space_id = $1 and message_id = $2", s.acme.Id, said.Id)
	a.sql(t, "update files set deleted_at = now() where space_id = $1 and id = $2", s.acme.Id, notes.Id)
	a.copyAgain(t, s.acme, said.Id)
	if n := thumbnails(); n != 2 {
		t.Errorf("%d pictures of the copy have their thumbnail, want both", n)
	}
	if n := a.count(t, "select count(*) from files where space_id = $1 and original_id = $2 and deleted_at is not null", s.globex.Id, notes.Id); n != 1 {
		t.Error("the copy keeps the notes that its original lost")
	}
}

// A file that nothing scanned says so in the other space as well: its copy is not scanned there, and without the mark
// an image that the installation lets have a thumbnail (docs/specification.md 3.11) would look checked.
func TestAFileNobodyScannedStaysMarkedInTheOtherSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.Scanner = nil
	a.UnscannedThumbnails = true
	s := a.sharing(t)
	chart := a.upload(t, s.ada, s.acme, s.launch.Id, "chart.png", pngOf(t, 64, 48))
	notes := a.upload(t, s.ada, s.acme, s.launch.Id, "notes.txt", []byte("the plan for the launch"))
	a.sayWith(t, s.ada, s.acme, s.launch.Id, "the chart and the notes", chart.Id, notes.Id)

	// With the thumbnail, which the copy gets once acme has made it.
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the files in globex", func(message openapi.Message) bool {
		return message.Body == "the chart and the notes" && len(message.Attachments) == 2 &&
			slices.ContainsFunc(message.Attachments, func(file openapi.File) bool { return file.Name == "chart.png" && file.Thumbnail != nil })
	})
	for _, file := range copy.Attachments {
		if !file.Unscanned {
			t.Errorf("the copy of %s in globex is %+v, want it marked as not checked like its original", file.Name, file)
		}
	}
}

// A file the scan blocks never reaches the other space: the copy gets the released file of its message and nothing
// of the blocked one, not even a record.
func TestABlockedFileIsNeverCopiedToTheOtherSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	// Held, so that the blocked file is still in the scan when it is sent, as a browser sends it.
	release := a.holdScans()
	s := a.sharing(t)
	plan := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", []byte("the plan for the launch"))
	virus := a.upload(t, s.ada, s.acme, s.launch.Id, "eicar.com", []byte(eicar))
	said := a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan and something else", plan.Id, virus.Id)
	close(release)

	eventually(t, "the block in acme", func() bool { return a.file(t, s.ada, s.acme, virus.Id).Status == openapi.Blocked })
	// Once its scan has run, the job that copies the message after the block is queued; once that has run, the copy
	// is as it stays.
	eventually(t, "the scan of the blocked file", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'file_scan' and args->>'fileId' = $1 and state = 'completed'", virus.Id.String()) == 1
	})
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the released file in globex", func(message openapi.Message) bool {
		return message.Body == "the plan and something else" && slices.ContainsFunc(message.Attachments, func(file openapi.File) bool {
			return file.Name == "plan.txt" && file.Status == openapi.Released
		})
	})
	a.copiesWorked(t, said.Id)

	for _, message := range a.history(t, s.tim, s.globex, s.copy.Id, "") {
		if message.Id == copy.Id && (len(message.Attachments) != 1 || message.Attachments[0].Name != "plan.txt") {
			t.Errorf("the copy carries %+v, want only plan.txt", message.Attachments)
		}
	}
	if n := a.count(t, "select count(*) from files where space_id = $1 and original_id = $2", s.globex.Id, virus.Id); n != 0 {
		t.Errorf("globex holds %d copies of the blocked file", n)
	}
}

// A channel archived or made the main channel after its invitation went out is not shared: an archived channel's
// invitation can no longer be accepted, and a copy accepted anyway, or before the channel was archived, ends once the
// space that shared the channel looks at it (shared_start). Neither side stays shared.
func TestAChannelArchivedOrMadeMainMeanwhileIsNotShared(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, globex := a.space(t, ada, "acme"), a.space(t, bob, "globex")
	accept := func(token, name string) answer {
		return a.call(t, bob, http.MethodPost, spacePath(globex, "/shared-channels"), object{"token": token, "name": name, "memberIds": []uuid.UUID{}})
	}
	var copies []uuid.UUID

	// Archived before the acceptance: an open invitation does not hold up the archive, but its link is gone then.
	launch := a.channel(t, ada, acme, "launch", nil)
	_, launchToken := a.channelInvitation(t, ada, acme, launch.Id)
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, launch.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive with an open invitation: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, "/api/v1/channel-invitations/"+launchToken, nil); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("the link into the archived channel: status %d, body %q", got.status, got.body)
	}
	if got := accept(launchToken, "acme-launch"); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("accepting for the archived channel: status %d, body %q", got.status, got.body)
	}

	// Made the main channel before the acceptance: refused at once, or the copy ends once acme looks.
	news := a.channel(t, ada, acme, "news", nil)
	_, newsToken := a.channelInvitation(t, ada, acme, news.Id)
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, news.Id), object{"main": true}); got.status != http.StatusOK {
		t.Fatalf("make main with an open invitation: status %d, body %q", got.status, got.body)
	}
	switch got := accept(newsToken, "acme-news"); got.status {
	case http.StatusCreated:
		copies = append(copies, into[openapi.SharedChannelCreated](t, got, http.StatusCreated).Conversation.Id)
	case http.StatusGone:
	default:
		t.Errorf("accepting for the new main channel: status %d, body %q", got.status, got.body)
	}

	// Archived after the acceptance, before acme linked its side: acme does not share the channel yet, so nothing holds
	// up the archive.
	plans := a.channel(t, ada, acme, "plans", nil)
	_, plansToken := a.channelInvitation(t, ada, acme, plans.Id)
	copies = append(copies, into[openapi.SharedChannelCreated](t, accept(plansToken, "acme-plans"), http.StatusCreated).Conversation.Id)
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, plans.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive after the acceptance: status %d, body %q", got.status, got.body)
	}

	a.startWorker(t)
	for _, copy := range copies {
		eventually(t, "globex's copy ends", func() bool { return a.conversation(t, bob, globex, copy).Shared == nil })
	}
	eventually(t, "acme looks at every acceptance", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'shared_start' and state <> 'completed'") == 0
	})
	for name, channel := range map[string]uuid.UUID{"launch": launch.Id, "news": news.Id, "plans": plans.Id} {
		if shared := a.conversation(t, ada, acme, channel).Shared; shared != nil {
			t.Errorf("acme's %s is shared: %+v", name, shared)
		}
	}
	for _, space := range []openapi.Space{acme, globex} {
		if n := a.activeLinks(t, space); n != 0 {
			t.Errorf("%s keeps %d links", space.Slug, n)
		}
	}
}

// Once either space ends a shared channel, nothing written in either conversation is copied any more: no job is
// even queued for it, nor for an edit of a message from before.
func TestNothingIsCopiedAfterASharedChannelEnded(t *testing.T) {
	t.Parallel()
	type side struct {
		who          *person
		space        openapi.Space
		conversation uuid.UUID
	}
	for _, ender := range []string{"acme", "globex"} {
		t.Run("ended by "+ender, func(t *testing.T) {
			a := newApp(t)
			s := a.sharing(t)
			before := a.say(t, s.ada, s.acme, s.launch.Id, "before the end")
			a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("before the end"))
			here, there := side{s.ada, s.acme, s.launch.Id}, side{s.bob, s.globex, s.copy.Id}
			if ender == "globex" {
				here, there = there, here
			}

			if got := a.call(t, here.who, http.MethodDelete, spacePath(here.space, "/shared-channels/", here.conversation.String()), nil); got.status != http.StatusNoContent {
				t.Fatalf("end: status %d, body %q", got.status, got.body)
			}
			// The side that ended it copies nothing from the moment the request returns.
			said := a.say(t, here.who, here.space, here.conversation, "after the end, where it was ended")
			if n := a.copyJobs(t, said.Id); n != 0 {
				t.Errorf("%d jobs copy a message written after the end in %s", n, here.space.Slug)
			}
			eventually(t, "the other side ends", func() bool {
				return a.conversation(t, there.who, there.space, there.conversation).Shared == nil
			})
			said = a.say(t, there.who, there.space, there.conversation, "after the end, on the other side")
			if n := a.copyJobs(t, said.Id); n != 0 {
				t.Errorf("%d jobs copy a message written after the end in %s", n, there.space.Slug)
			}

			jobs := a.copyJobs(t, before.Id)
			if got := a.call(t, s.ada, http.MethodPatch, messagePath(s.acme, s.launch.Id, before.Id), object{"body": "edited after the end"}); got.status != http.StatusOK {
				t.Fatalf("edit: status %d, body %q", got.status, got.body)
			}
			if n := a.copyJobs(t, before.Id); n != jobs {
				t.Errorf("an edit after the end queued %d jobs to copy it", n-jobs)
			}
		})
	}
}

// Deleting a space ends its shared channels as if it ended them itself: the other space's side ends and keeps what
// was said, and restoring the space does not bring the connection back.
func TestDeletingASpaceEndsItsSharedChannelsForGood(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.say(t, s.ada, s.acme, s.launch.Id, "before the deletion")
	a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("before the deletion"))

	if got := a.call(t, s.ada, http.MethodPut, spacePath(s.acme, "/deletion"), object{"slug": s.acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete acme: status %d, body %q", got.status, got.body)
	}
	eventually(t, "globex's side ends", func() bool { return a.conversation(t, s.tim, s.globex, s.copy.Id).Shared == nil })
	if !slices.ContainsFunc(a.history(t, s.tim, s.globex, s.copy.Id, ""), saying("before the deletion")) {
		t.Error("globex lost what was said before acme was deleted")
	}

	if got := a.call(t, s.ada, http.MethodDelete, spacePath(s.acme, "/deletion"), nil); got.status != http.StatusNoContent {
		t.Fatalf("restore acme: status %d, body %q", got.status, got.body)
	}
	if shared := a.conversation(t, s.ada, s.acme, s.launch.Id).Shared; shared != nil {
		t.Errorf("acme's channel is shared again after the restore: %+v", shared)
	}
	for _, space := range []openapi.Space{s.acme, s.globex} {
		if n := a.activeLinks(t, space); n != 0 {
			t.Errorf("%s keeps %d links after the restore", space.Slug, n)
		}
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'shared_start'"); n != 1 {
		t.Errorf("%d jobs link a channel, want only the one of the acceptance", n)
	}
	for _, said := range []openapi.Message{
		a.say(t, s.ada, s.acme, s.launch.Id, "after the restore"),
		a.say(t, s.tim, s.globex, s.copy.Id, "anybody there?"),
	} {
		if n := a.copyJobs(t, said.Id); n != 0 {
			t.Errorf("%d jobs copy %q after the restore", n, said.Body)
		}
	}
}

// An invitation into a channel is accepted once and only by another space: a used or revoked one is gone, and a
// space that presents an invitation of its own is told the same, which leaves the invitation open for another space.
func TestAChannelInvitationIsAcceptedOnceAndOnlyByAnotherSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.acceptedSharing(t)
	eve := a.person(t, "eve")
	initech := a.space(t, eve, "initech")
	accept := func(who *person, space openapi.Space, token, name string) answer {
		return a.call(t, who, http.MethodPost, spacePath(space, "/shared-channels"), object{"token": token, "name": name, "memberIds": []uuid.UUID{}})
	}

	// Used: globex accepted it.
	if got := accept(eve, initech, s.invitationToken, "acme-launch"); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("initech accepts the used invitation: status %d, body %q", got.status, got.body)
	}
	if got := accept(s.bob, s.globex, s.invitationToken, "acme-launch-again"); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("globex accepts the used invitation again: status %d, body %q", got.status, got.body)
	}

	// Revoked.
	plans := a.channel(t, s.ada, s.acme, "plans", nil)
	invitation, revoked := a.channelInvitation(t, s.ada, s.acme, plans.Id)
	if got := a.call(t, s.ada, http.MethodDelete, spacePath(s.acme, "/channel-invitations/", invitation.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodGet, "/api/v1/channel-invitations/"+revoked, nil); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("the link of the revoked invitation: status %d, body %q", got.status, got.body)
	}
	if got := accept(s.bob, s.globex, revoked, "acme-plans"); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("globex accepts the revoked invitation: status %d, body %q", got.status, got.body)
	}

	// Its own space.
	news := a.channel(t, s.ada, s.acme, "news", nil)
	_, own := a.channelInvitation(t, s.ada, s.acme, news.Id)
	if got := accept(s.ada, s.acme, own, "news-copy"); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("acme accepts its own invitation: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodGet, "/api/v1/channel-invitations/"+own, nil); got.status != http.StatusOK {
		t.Errorf("the invitation after acme presented it: status %d, body %q", got.status, got.body)
	}

	// None of the refusals created a channel.
	for _, refused := range []struct {
		space openapi.Space
		name  string
	}{{initech, "acme-launch"}, {s.globex, "acme-launch-again"}, {s.globex, "acme-plans"}, {s.acme, "news-copy"}} {
		if n := a.count(t, "select count(*) from conversations where space_id = $1 and name = $2", refused.space.Id, refused.name); n != 0 {
			t.Errorf("%s has a channel %s", refused.space.Slug, refused.name)
		}
	}
	// The invitation acme presented itself is still there for another space.
	if got := accept(eve, initech, own, "acme-news"); got.status != http.StatusCreated {
		t.Errorf("initech accepts the invitation acme presented: status %d, body %q", got.status, got.body)
	}
}

// Whoever is the last of their space in a shared channel takes its connection along when they are removed from the
// space, and with the last connection end the direct messages shared with the other one. A job that notifies about a
// message there holds the direct message and then its members: the removal locks the direct messages before the member,
// so that the two take turns. When it locked the member first, each waited for the other, and PostgreSQL ended one of
// them (#200).
func TestARemovalThatEndsSharedDirectMessagesTakesTurnsWithTheirNotifications(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	a := newApp(t)
	s := a.sharing(t)
	var adaHere openapi.MemberRef
	eventually(t, "ada in globex's copy", func() bool {
		var ok bool
		adaHere, ok = a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		return ok
	})
	direct := a.direct(t, s.tim, s.globex, adaHere.Id)
	if direct.Shared == nil {
		t.Fatalf("the direct message is %+v, want it shared", direct)
	}
	if got := a.call(t, s.bob, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", s.bobMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave the copy: status %d, body %q", got.status, got.body)
	}

	// What the job locks first (HoldConversation).
	owner := a.database.Owner(t)
	job, err := owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = job.Rollback(ctx) }()
	if _, err := job.Exec(ctx, "select 1 from conversations where id = $1 for key share", direct.Id); err != nil {
		t.Fatal(err)
	}
	removal := a.requestAsync(s.bob.client, http.MethodDelete, spacePath(s.globex, "/members/", s.timMember.String()), a.writing(), "")
	eventually(t, "the removal waiting for the direct message", func() bool {
		select {
		case got := <-removal:
			t.Fatalf("the removal did not wait for the direct message: status %d, %v", got.answer.status, got.err)
		default:
		}
		return a.count(t, "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", owner.PgConn().PID()) > 0
	})
	// And then (AddNotifications). Nobody may keep it waiting: the only one who could waits for the job.
	if _, err := job.Exec(ctx, "select 1 from memberships where id = $1 for share nowait", s.timMember); err != nil {
		t.Fatalf("the removal holds the member while it waits for the direct message: %v", err)
	}
	if err := job.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := answered(t, "the removal", removal); got.status != http.StatusNoContent {
		t.Fatalf("remove tim: status %d, body %q", got.status, got.body)
	}
	if n := a.activeLinks(t, s.globex); n != 0 {
		t.Errorf("globex still shares %d conversations, want none", n)
	}
}

// shareAnother has globex or another space take in a second channel of acme, and returns it on both sides.
func (a *app) shareAnother(t *testing.T, s sharing, name string, who *person, space openapi.Space, members ...uuid.UUID) (there, here openapi.Conversation) {
	t.Helper()
	there = a.channel(t, s.ada, s.acme, name, nil)
	_, token := a.channelInvitation(t, s.ada, s.acme, there.Id)
	here = into[openapi.SharedChannelCreated](t, a.call(t, who, http.MethodPost, spacePath(space, "/shared-channels"),
		object{"token": token, "name": "acme-" + name, "memberIds": members}), http.StatusCreated).Conversation
	eventually(t, name+" linked in acme", func() bool { return a.conversation(t, s.ada, s.acme, there.Id).Shared != nil })
	return there, here
}

// Two who had a direct message while their spaces shared a channel go on in the same one when the spaces share again:
// the side that did not open it links the one it has.
func TestASharedDirectMessageIsTakenUpAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var adaHere openapi.MemberRef
	eventually(t, "ada in globex's copy", func() bool {
		var ok bool
		adaHere, ok = a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		return ok
	})
	direct := a.direct(t, s.tim, s.globex, adaHere.Id)
	inAcme := func(shared bool) (ids []uuid.UUID) {
		for _, conversation := range a.conversations(t, s.ada, s.acme) {
			if conversation.Kind == openapi.Dm && (conversation.Shared != nil) == shared {
				ids = append(ids, conversation.Id)
			}
		}
		return ids
	}
	eventually(t, "the direct message in acme", func() bool { return len(inAcme(true)) == 1 })
	copied := inAcme(true)[0]
	if got := a.call(t, s.ada, http.MethodDelete, spacePath(s.acme, "/shared-channels/", s.launch.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("end: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the end on both sides", func() bool {
		return len(inAcme(false)) == 1 && a.conversation(t, s.tim, s.globex, direct.Id).Shared == nil && a.activeLinks(t, s.globex) == 0
	})

	_, here := a.shareAnother(t, s, "again", s.bob, s.globex, s.timMember)
	eventually(t, "ada in globex's new copy", func() bool {
		_, ok := a.standIn(t, s.tim, s.globex, here.Id, "Ada")
		return ok
	})
	if again := a.direct(t, s.tim, s.globex, adaHere.Id); again.Id != direct.Id || again.Shared == nil {
		t.Fatalf("the direct message opened again is %+v, want %s shared", again, direct.Id)
	}
	eventually(t, "acme's side of the direct message linked again", func() bool { return slices.Equal(inAcme(true), []uuid.UUID{copied}) })
	a.say(t, s.tim, s.globex, direct.Id, "where were we?")
	a.copied(t, s.ada, s.acme, copied, "the message in acme's direct message", saying("where were we?"))
}

// Who comes back takes their stand-in's place in every channel the spaces share.
func TestAMemberWhoComesBackTakesTheStandInsPlaceInEveryChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	plans, plansHere := a.shareAnother(t, s, "plans", s.bob, s.globex, s.timMember)
	channels, copies := []uuid.UUID{s.launch.Id, plans.Id}, []uuid.UUID{s.copy.Id, plansHere.Id}
	standsIn := func(present bool) func() bool {
		return func() bool {
			return !slices.ContainsFunc(channels, func(channel uuid.UUID) bool {
				_, ok := a.standIn(t, s.ada, s.acme, channel, "Tim")
				return ok != present
			})
		}
	}
	isIn := func(who *person, space openapi.Space, conversations []uuid.UUID, member uuid.UUID, present bool) func() bool {
		return func() bool {
			return !slices.ContainsFunc(conversations, func(conversation uuid.UUID) bool {
				return present != slices.ContainsFunc(a.channelMembers(t, who, space, conversation), func(m openapi.ConversationMember) bool { return m.Member.Id == member })
			})
		}
	}
	eventually(t, "tim's stand-in in both channels", standsIn(true))
	timInAcme := a.join(t, s.ada, s.acme, s.tim, "member").Id
	eventually(t, "tim leaves globex's copies", isIn(s.bob, s.globex, copies, s.timMember, false))
	if got := a.call(t, s.ada, http.MethodDelete, memberPath(s.acme, timInAcme), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove tim from acme: status %d, body %q", got.status, got.body)
	}
	for _, copy := range copies {
		a.addTo(t, s.bob, s.globex, copy, s.timMember)
	}
	eventually(t, "tim's new stand-in in both channels", standsIn(true))
	// What he follows and what he was told of in each channel goes with the stand-in, before he is in the next one.
	for i, copy := range copies {
		root := a.say(t, s.bob, s.globex, copy, fmt.Sprintf("question %d", i))
		a.reply(t, s.tim, s.globex, copy, root.Id, fmt.Sprintf("answer %d", i))
		a.copied(t, s.ada, s.acme, channels[i], "the question in acme", saying(fmt.Sprintf("question %d", i)))
	}

	if back := a.join(t, s.ada, s.acme, s.tim, "member"); back.Id != timInAcme {
		t.Fatalf("tim comes back as %s, want %s", back.Id, timInAcme)
	}
	eventually(t, "tim in both channels as acme's member", isIn(s.ada, s.acme, channels, timInAcme, true))
	eventually(t, "his stand-in in neither", standsIn(false))
	eventually(t, "tim leaves globex's copies again", isIn(s.bob, s.globex, copies, s.timMember, false))
	eventually(t, "his stand-in gone from the space", func() bool {
		return a.count(t, `select count(*) from external_members e join memberships m on m.space_id = e.space_id and m.id = e.member_id
			where e.space_id = $1 and e.peer_member_id = $2 and m.status = 'active'`, s.acme.Id, s.timMember) == 0
	})
}

// Who took part from two spaces has two stand-ins in the space that shared its channels, and is forgotten as both.
func TestEveryStandInOfADeletedAccountIsForgotten(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	eve := a.person(t, "eve")
	initech := a.space(t, eve, "initech")
	timInInitech := a.join(t, eve, initech, s.tim, "member").Id
	plans, _ := a.shareAnother(t, s, "plans", eve, initech, timInInitech)
	eventually(t, "tim's stand-ins in both channels", func() bool {
		_, first := a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		_, second := a.standIn(t, s.ada, s.acme, plans.Id, "Tim")
		return first && second
	})
	a.holdDeletions(t)
	if deleted := a.deleteAccount(t, s.tim, s.tim.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, s.tim); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	eventually(t, "acme forgets both of tim's stand-ins", func() bool {
		return a.count(t, `select count(*) from external_members e join memberships m on m.space_id = e.space_id and m.id = e.member_id
			where e.space_id = $1 and e.peer_member_id = any($2) and e.forgotten and e.peer_account_id is null and m.display_name = ''`,
			s.acme.Id, []uuid.UUID{s.timMember, timInInitech}) == 2
	})
}

// A space that is deleted ends every channel it shares in one transaction, with one other space or several, and the
// direct messages it shares with their people.
func TestDeletingASpaceEndsEveryChannelItShares(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	eve := a.person(t, "eve")
	initech := a.space(t, eve, "initech")
	a.shareAnother(t, s, "plans", s.bob, s.globex, s.timMember)
	stock, _ := a.shareAnother(t, s, "stock", eve, initech)
	a.shareAnother(t, s, "audit", eve, initech)
	var timHere, eveHere openapi.MemberRef
	eventually(t, "the others in acme's channels", func() bool {
		var tim, eve bool
		timHere, tim = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		eveHere, eve = a.standIn(t, s.ada, s.acme, stock.Id, "Eve")
		return tim && eve
	})
	for _, other := range []openapi.MemberRef{timHere, eveHere} {
		if direct := a.direct(t, s.ada, s.acme, other.Id); direct.Shared == nil {
			t.Fatalf("the direct message with %s is %+v, want it shared", other.Name, direct)
		}
	}
	if n := a.activeLinks(t, s.acme); n != 6 {
		t.Fatalf("acme shares %d conversations, want 4 channels and 2 direct messages", n)
	}

	if got := a.call(t, s.ada, http.MethodPut, spacePath(s.acme, "/deletion"), object{"slug": s.acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete acme: status %d, body %q", got.status, got.body)
	}
	if n := a.activeLinks(t, s.acme); n != 0 {
		t.Errorf("acme still shares %d conversations", n)
	}
	eventually(t, "the other sides end", func() bool { return a.activeLinks(t, s.globex)+a.activeLinks(t, initech) == 0 })
	if n := a.count(t, "select count(*) from memberships where space_id = $1 and kind = 'external' and status = 'active'", s.acme.Id); n != 0 {
		t.Errorf("%d people of the other spaces are still active in acme", n)
	}
}

// Whoever is the last in several private channels takes all of them along when they are removed from the space, with
// what was to be sent there and what they share.
func TestEveryPrivateChannelGoesWithItsLastMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	_, plans := a.shareAnother(t, s, "plans", s.bob, s.globex, s.timMember)
	copies := []uuid.UUID{s.copy.Id, plans.Id}
	for _, copy := range copies {
		// What bob wants to send there stays when he leaves the channel, and goes only with it.
		a.schedule(t, s.bob, s.globex, copy, object{"body": "from bob"})
		if got := a.call(t, s.bob, http.MethodDelete, conversationPath(s.globex, copy, "/members/", s.bobMember.String()), nil); got.status != http.StatusNoContent {
			t.Fatalf("bob leaves a copy: status %d, body %q", got.status, got.body)
		}
	}
	channels := slices.Concat(copies, []uuid.UUID{
		a.channel(t, s.tim, s.globex, "den", object{"private": true}).Id, a.channel(t, s.tim, s.globex, "attic", object{"private": true}).Id,
	})
	for _, channel := range channels {
		a.schedule(t, s.tim, s.globex, channel, object{"body": "later"})
	}
	if n := a.count(t, "select count(*) from scheduled_messages where conversation_id = any($1)", channels); n != 6 {
		t.Fatalf("%d messages are to be sent there, want bob's 2 and tim's 4", n)
	}

	if got := a.call(t, s.bob, http.MethodDelete, memberPath(s.globex, s.timMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove tim: status %d, body %q", got.status, got.body)
	}
	// Deleted, or purged by the job already.
	if n := a.count(t, "select count(*) from conversations where id = any($1) and deleted_at is null", channels); n != 0 {
		t.Errorf("%d of tim's private channels are left, want none", n)
	}
	if n := a.count(t, "select count(*) from scheduled_messages where conversation_id = any($1)", channels); n != 0 {
		t.Errorf("%d messages are still to be sent there", n)
	}
	if n := a.activeLinks(t, s.globex); n != 0 {
		t.Errorf("globex still shares %d conversations", n)
	}
	eventually(t, "acme's side ends", func() bool { return a.activeLinks(t, s.acme) == 0 })
}

// A copy that waits for its conversation while its author gets another name does not write the old one back: it changes
// no stand-in without the lock of the space, and reads the author again instead.
func TestACopyThatWaitedDoesNotBringAnOldNameBack(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	a := newApp(t)
	s := a.sharing(t)
	var adaHere openapi.MemberRef
	eventually(t, "ada in globex's copy", func() bool {
		var ok bool
		adaHere, ok = a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		return ok
	})
	owner := a.database.Owner(t)
	holder, err := owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(ctx) }()
	if _, err := holder.Exec(ctx, "select 1 from conversations where id = $1 for update", s.copy.Id); err != nil {
		t.Fatal(err)
	}
	a.say(t, s.ada, s.acme, s.launch.Id, "who am I?")
	eventually(t, "the copy waiting for the conversation", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'shared_message' and state = 'running'") == 1 &&
			a.count(t, "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", owner.PgConn().PID()) > 0
	})
	// As the copy of another channel's members leaves it.
	a.sql(t, "update memberships set display_name = 'Augusta' where id = any($1)", []uuid.UUID{s.adaMember, adaHere.Id})
	if err := holder.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	message := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("who am I?"))
	if message.Author.Id != adaHere.Id || message.Author.Name != "Augusta" {
		t.Errorf("the message is by %+v, want ada's stand-in as Augusta", message.Author)
	}
}

// A stand-in whose last channel its person took over is marked as gone, also when that person left the space again
// before the job was done.
func TestAStandInWithoutAChannelIsGoneAlsoWhenItsPersonLeftAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var timHere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timHere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	if got := a.call(t, s.ada, http.MethodDelete, memberPath(s.acme, s.miaMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove mia: status %d, body %q", got.status, got.body)
	}
	// What the job finds in its last step: the channel is taken over, and the member it did it for is gone.
	a.sql(t, "delete from conversation_members where conversation_id = $1 and member_id = $2", s.launch.Id, timHere.Id)
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jobs.Insert(context.Background(), chat.SharedReturnArgs{SpaceID: s.acme.Id, StandInID: timHere.Id, MemberID: s.miaMember}, nil); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the stand-in gone from the space", func() bool {
		return a.count(t, "select count(*) from memberships where id = $1 and status = 'removed'", timHere.Id) == 1
	})
}

// Somebody taken out of a channel while the job that puts them in their stand-in's place waits for the space does not get
// back in: the job lists the channels before it waits, and takes the place only where the stand-in still is.
func TestNobodyTakesThePlaceOfAStandInThatHasLeft(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	a := newApp(t)
	s := a.sharing(t)
	plans, _ := a.shareAnother(t, s, "plans", s.bob, s.globex, s.timMember)
	var timHere openapi.MemberRef
	eventually(t, "tim in both channels of acme", func() bool {
		_, inPlans := a.standIn(t, s.ada, s.acme, plans.Id, "Tim")
		var inLaunch bool
		timHere, inLaunch = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return inPlans && inLaunch
	})
	eventually(t, "the jobs of the shared channels", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind like 'shared_%' and state <> 'completed'") == 0
	})
	eveMember := a.join(t, s.ada, s.acme, a.person(t, "eve"), "member").Id

	owner := a.database.Owner(t)
	holder, err := owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(ctx) }()
	if _, err := holder.Exec(ctx, "select 1 from spaces where id = $1 for no key update", s.acme.Id); err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	queued, err := jobs.Insert(ctx, chat.SharedReturnArgs{SpaceID: s.acme.Id, StandInID: timHere.Id, MemberID: eveMember}, nil)
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "the job waiting for the space", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'running'", queued.Job.ID) == 1 &&
			a.count(t, "select count(*) from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", owner.PgConn().PID()) > 0
	})
	// As the copy of globex's members does it, once tim is taken out of globex's side of one of the channels.
	if _, err := holder.Exec(ctx, "delete from conversation_members where conversation_id = $1 and member_id = $2", s.launch.Id, timHere.Id); err != nil {
		t.Fatal(err)
	}
	if err := holder.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the job done", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", queued.Job.ID) == 1
	})
	for _, channel := range []struct {
		openapi.Conversation
		want int
	}{{s.launch, 0}, {plans, 1}} {
		if n := a.count(t, "select count(*) from conversation_members where conversation_id = $1 and member_id = $2", channel.Id, eveMember); n != channel.want {
			t.Errorf("the member is in %s %d times, want %d", channel.Name, n, channel.want)
		}
	}
}

// A message names two people whose accounts are being deleted, its author and who reacted: its next copy forgets both,
// whichever of their stand-ins came first.
func TestACopyForgetsEverybodyWhoseAccountGoes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	dan, zoe := a.person(t, "dan"), a.person(t, "zoe")
	danMember, zoeMember := a.join(t, s.bob, s.globex, dan, "member").Id, a.join(t, s.bob, s.globex, zoe, "member").Id
	// Zoe's stand-in is older than dan's, whose own membership is older than hers.
	for _, member := range []struct {
		id   uuid.UUID
		name string
	}{{zoeMember, "Zoe"}, {danMember, "Dan"}} {
		a.addTo(t, s.bob, s.globex, s.copy.Id, member.id)
		eventually(t, member.name+" in acme's channel", func() bool {
			_, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, member.name)
			return ok
		})
	}
	said := a.say(t, zoe, s.globex, s.copy.Id, "we are leaving")
	if got := a.reactWith(t, dan, s.globex, s.copy.Id, said.Id, "👍"); got.status != http.StatusOK && got.status != http.StatusNoContent {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, "the message with its reaction in acme", func(message openapi.Message) bool {
		return message.Body == "we are leaving" && len(message.Reactions) == 1
	})
	a.copiesWorked(t, said.Id)

	// As the deletion begins, before its own jobs have run.
	a.sql(t, "update accounts set deleted_at = now() where id = any($1)", []uuid.UUID{dan.id, zoe.id})
	a.sql(t, "update messages set revision = revision + 1 where space_id = $1 and id = $2", s.globex.Id, said.Id)
	a.copyAgain(t, s.globex, said.Id)
	if n := a.count(t, "select count(*) from external_members where space_id = $1 and peer_member_id = any($2) and forgotten and peer_account_id is null",
		s.acme.Id, []uuid.UUID{danMember, zoeMember}); n != 2 {
		t.Errorf("acme has forgotten %d of the two", n)
	}
}
