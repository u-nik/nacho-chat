//go:build integration

package api_test

import (
	"context"
	"io"
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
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
	a.scanner = heldScanner{release: release, scanner: a.scanner}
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

// A file the scan blocks never reaches the other space: the copy gets the released file of its message and nothing
// of the blocked one, not even a record.
func TestABlockedFileIsNeverCopiedToTheOtherSpace(t *testing.T) {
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
