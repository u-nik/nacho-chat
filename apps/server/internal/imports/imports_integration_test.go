//go:build integration

package imports_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/clamav"
	"github.com/u-nik/nacho-chat/apps/server/internal/imports"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack/slacktest"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

func TestMain(m *testing.M) { apptest.Main(m) }

// workspace is a space with an owner, Anna, and a member, Ben, who both have an address the export of slacktest names.
type workspace struct {
	*apptest.Domain
	space     openapi.Space
	anna, ben *apptest.Person
}

func newWorkspace(t *testing.T) *workspace {
	t.Helper()
	d := apptest.NewDomain(t)
	w := &workspace{Domain: d, anna: d.Person(t, "anna"), ben: d.Person(t, "ben")}
	w.space = d.Space(t, w.anna, "bakery")
	d.Join(t, w.anna, w.space, w.ben)
	return w
}

// upload registers an archive and puts it where the browser does.
func (w *workspace) upload(t *testing.T, archive []byte) openapi.SpaceImport {
	t.Helper()
	created, err := w.Imports.Create(t.Context(), w.anna.Principal(), w.space.Id, "en", openapi.SpaceImportCreate{Name: "export.zip", Size: int64(len(archive))})
	if err != nil {
		t.Fatalf("create import: %v", err)
	}
	request, err := http.NewRequestWithContext(t.Context(), http.MethodPut, created.Upload.Url, bytes.NewReader(archive))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range created.Upload.Headers {
		request.Header.Set(name, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("upload answered %d", response.StatusCode)
	}
	return created.Import
}

func (w *workspace) complete(t *testing.T, id uuid.UUID) {
	t.Helper()
	if _, err := w.Imports.Complete(t.Context(), w.anna.Principal(), w.space.Id, id); err != nil {
		t.Fatalf("confirm upload: %v", err)
	}
}

func (w *workspace) get(t *testing.T, id uuid.UUID) openapi.SpaceImport {
	t.Helper()
	found, err := w.Imports.Get(t.Context(), w.anna.Principal(), w.space.Id, id)
	if err != nil {
		t.Fatalf("read import: %v", err)
	}
	return found
}

// steps works the jobs of the imports one after the other, as the queue would, until none is left. between runs after
// each of them.
func (w *workspace) steps(t *testing.T, worker *imports.StepWorker, between func(n int)) {
	t.Helper()
	for n := 1; ; n++ {
		if n > 500 {
			t.Fatal("the import does not come to an end")
		}
		var id int64
		var raw []byte
		err := w.Owner(t).QueryRow(t.Context(), "select id, args from river.river_job where kind = 'import_step' and state <> 'completed' order by id limit 1").Scan(&id, &raw)
		if err != nil {
			return
		}
		var args imports.StepArgs
		if err := json.Unmarshal(raw, &args); err != nil {
			t.Fatal(err)
		}
		// Taken before it is worked: what it queues itself is another job.
		w.SQL(t, "update river.river_job set state = 'completed', finalized_at = now() where id = $1", id)
		err = worker.Work(t.Context(), step(args))
		var snoozed *river.JobSnoozeError
		if errors.As(err, &snoozed) {
			w.purge(t)
			w.SQL(t, "update river.river_job set state = 'available', finalized_at = null where id = $1", id)
		} else if err != nil {
			t.Fatalf("step %s: %v", args.Step, err)
		}
		if between != nil {
			between(n)
		}
	}
}

func step(args imports.StepArgs) *river.Job[imports.StepArgs] {
	return &river.Job[imports.StepArgs]{JobRow: &rivertype.JobRow{Attempt: 1, MaxAttempts: 10}, Args: args}
}

// purge removes the channels that wait for it.
func (w *workspace) purge(t *testing.T) {
	t.Helper()
	rows, err := w.Owner(t).Query(t.Context(), "select id, args from river.river_job where kind = 'conversation_purge' and state <> 'completed'")
	if err != nil {
		t.Fatal(err)
	}
	queued := map[int64]chat.PurgeArgs{}
	for rows.Next() {
		var id int64
		var raw []byte
		var args chat.PurgeArgs
		if err := errors.Join(rows.Scan(&id, &raw), json.Unmarshal(raw, &args)); err != nil {
			t.Fatal(err)
		}
		queued[id] = args
	}
	rows.Close()
	for id, args := range queued {
		if err := chat.NewPurgeWorker(w.Tenants).Work(t.Context(), &river.Job[chat.PurgeArgs]{JobRow: &rivertype.JobRow{}, Args: args}); err != nil {
			t.Fatalf("purge channel: %v", err)
		}
		w.SQL(t, "update river.river_job set state = 'completed', finalized_at = now() where id = $1", id)
	}
}

// ready brings an archive to where the owner chooses.
func (w *workspace) ready(t *testing.T, worker *imports.StepWorker, archive []byte) uuid.UUID {
	t.Helper()
	id := w.upload(t, archive).Id
	w.complete(t, id)
	w.steps(t, worker, nil)
	if found := w.get(t, id); found.Status != openapi.SpaceImportReady {
		t.Fatalf("after the check the import is %s (%v)", found.Status, found.Failure)
	}
	return id
}

// choose starts the import with the channels as they are proposed, all or those named.
func (w *workspace) choose(t *testing.T, id uuid.UUID, only ...string) {
	t.Helper()
	channels, err := w.Imports.ListChannels(t.Context(), w.anna.Principal(), w.space.Id, id, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var choice openapi.SpaceImportSelection
	for _, channel := range channels.Items {
		if len(only) == 0 || slices.Contains(only, channel.SourceName) {
			choice.Channels = append(choice.Channels, openapi.ImportChannelChoice{Id: channel.Id, Name: channel.Name})
		}
	}
	if _, err := w.Imports.Start(t.Context(), w.anna.Principal(), w.space.Id, id, choice); err != nil {
		t.Fatalf("start import: %v", err)
	}
}

func (w *workspace) channels(t *testing.T) map[string]openapi.Conversation {
	t.Helper()
	list, err := w.Chat.ListChannels(t.Context(), w.ben.Principal(), w.space.Id, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]openapi.Conversation{}
	for _, channel := range list.Items {
		found[channel.Name] = channel
	}
	return found
}

func said(message openapi.Message) string {
	mark := ""
	if message.Author.Kind == openapi.MemberKindImported {
		mark = "*"
	}
	line := fmt.Sprintf("%s %s%s: %s", message.CreatedAt.UTC().Format("2006-01-02 15:04:05.000000"), message.Author.Name, mark, message.Body)
	if message.Kind == openapi.Action {
		line += " [action]"
	}
	if message.EditedAt != nil {
		line += " [edited " + message.EditedAt.UTC().Format("15:04:05") + "]"
	}
	if message.DeletedAt != nil {
		line += " [deleted]"
	}
	for _, reaction := range message.Reactions {
		line += fmt.Sprintf(" [%s %d]", reaction.Emoji, reaction.Count)
	}
	return line
}

// history returns everything said in a channel, with the replies below the messages they answer, as Anna reads it, who
// belongs to every channel she has imported.
func (w *workspace) history(t *testing.T, channel uuid.UUID) []string {
	t.Helper()
	list, err := w.Chat.ListMessages(t.Context(), w.anna.Principal(), w.space.Id, channel, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, message := range list.Items {
		lines = append(lines, said(message))
		if message.Thread == nil {
			continue
		}
		replies, err := w.Chat.ListReplies(t.Context(), w.anna.Principal(), w.space.Id, channel, message.Id, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(replies.Items) != message.Thread.ReplyCount {
			t.Errorf("%q counts %d replies and has %d", message.Body, message.Thread.ReplyCount, len(replies.Items))
		}
		for _, reply := range replies.Items {
			lines = append(lines, "> "+said(reply))
		}
	}
	return lines
}

func same(t *testing.T, what string, got, want []string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("%s =\n%s\nwant\n%s", what, strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// expectedGeneral is the channel general of slacktest as it stands here, with the IDs of the members and of the channel
// ideas where the text names them.
func (w *workspace) expectedGeneral(t *testing.T, ideas uuid.UUID) []string {
	t.Helper()
	ben, carla := w.member(t, "ben@example.com"), w.member(t, "carla@example.com")
	return []string{
		"2021-03-04 09:28:20.000200 Anna: Good **morning** <@" + ben + "> and <@" + carla + ">, see <#" + ideas.String() + ">",
		"2021-03-04 09:30:00.000300 Carla*: Who brings the cake? [👍 2]",
		"> 2021-03-04 09:31:00.000400 Ben: I do",
		"> 2021-03-04 09:31:10.000500 Anna: Ben does!",
		"> 2021-03-05 09:30:00.000200 Carla*: It was good",
		"2021-03-04 09:31:10.000500 Anna: Ben does!",
		"2021-03-04 09:31:40.000600 Anna: The last word of an edit [edited 09:33:20]",
		"2021-03-04 09:31:50.000700 Ben: goes to the bakery [action]",
		"2021-03-04 09:32:00.000800 Dora*: 📎 recipe.pdf (1 MB)",
		"2021-03-04 09:32:10.000900 Deploy*: > **Build 12**\n> passed",
		"2021-03-04 09:32:20.001000 Deploy*: Build 13 passed",
		"2021-03-04 09:32:30.001100 Gil Guest*: Hello from outside",
		"2021-03-05 09:28:20.000100 Ben: Leftovers:\n- two slices\n- *crumbs*",
		"2021-03-06 03:06:40.000100 Anna: This file breaks off",
	}
}

// member returns the ID of whoever has an address, as a member or as the stand-in of an import.
func (w *workspace) member(t *testing.T, email string) string {
	t.Helper()
	var id uuid.UUID
	err := w.Owner(t).QueryRow(t.Context(), `select m.id from memberships m left join accounts a on a.id = m.account_id
		left join imported_members i on i.space_id = m.space_id and i.member_id = m.id
		where m.space_id = $1 and (a.email = $2 or i.email = $2)`, w.space.Id, email).Scan(&id)
	if err != nil {
		t.Fatalf("who has %s: %v", email, err)
	}
	return id.String()
}

func TestAnOwnerImportsAWorkspace(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	w.StartWorker(t)
	settled := func(id uuid.UUID, status openapi.SpaceImportStatus) openapi.SpaceImport {
		t.Helper()
		var found openapi.SpaceImport
		apptest.Eventually(t, "the import to be "+string(status), func() bool {
			found = w.get(t, id)
			return found.Status == status || found.Status == openapi.SpaceImportFailed
		})
		if found.Status != status {
			t.Fatalf("the import is %s (%v), want %s", found.Status, *found.Failure, status)
		}
		return found
	}
	main := w.MainChannel(t, w.anna, w.space)
	id := w.upload(t, slacktest.Pack(t, slacktest.Files(t))).Id
	w.complete(t, id)
	ready := settled(id, openapi.SpaceImportReady)

	// The preview says everything that will happen, and nothing has happened.
	want := openapi.SpaceImportContents{
		Channels: 3, Messages: 16, Members: 2, StandIns: 4, Files: 1, LeftOut: 2, Unreadable: 7, WorkspaceEmoji: 1, PrivateConversations: 1,
	}
	if ready.Contents != want || ready.Progress != 100 || ready.StartedBy.Name != "Anna" || ready.FileName != "export.zip" {
		t.Errorf("preview = %+v, want the contents %+v", ready, want)
	}
	channels, err := w.Imports.ListChannels(t.Context(), w.anna.Principal(), w.space.Id, id, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var shown []string
	for _, channel := range channels.Items {
		line := fmt.Sprintf("%s as %s, %d messages, %d files, archived %t", channel.SourceName, channel.Name, channel.Messages, channel.Files, channel.Archived)
		if channel.FirstAt != nil {
			line += ", " + channel.FirstAt.UTC().Format(time.DateOnly) + " to " + channel.LastAt.UTC().Format(time.DateOnly)
		}
		shown = append(shown, line)
	}
	same(t, "channels", shown, []string{
		"general as general-slack, 13 messages, 1 files, archived false, 2021-03-04 to 2021-03-06",
		"ideas as ideas, 3 messages, 0 files, archived true, 2022-01-10 to 2022-01-10",
		"quiet as quiet, 0 messages, 0 files, archived false",
	})
	people, err := w.Imports.ListPeople(t.Context(), w.anna.Principal(), w.space.Id, id, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	shown = nil
	for _, person := range people.Items {
		line := fmt.Sprintf("%s %d", person.Name, person.Messages)
		if person.Email != nil {
			line += " " + *person.Email
		}
		if person.Member != nil {
			line += " is " + person.Member.Name
		}
		if person.Bot {
			line += " (bot)"
		}
		shown = append(shown, line)
	}
	same(t, "people", shown, []string{
		"anna 6 anna@example.com is Anna", "Ben Bold 4 ben@example.com is Ben", "Carla 2 carla@example.com", "Deploy 2 (bot)", "Dora 1", "Gil Guest 1",
	})
	if n := len(w.channels(t)); n != 1 {
		t.Errorf("before the owner has chosen, there are %d channels", n)
	}

	w.choose(t, id, "general", "ideas")
	done := settled(id, openapi.SpaceImportDone)
	want = openapi.SpaceImportContents{
		Channels: 2, Messages: 16, Members: 2, StandIns: 4, Files: 1, LeftOut: 2, Unreadable: 7, WorkspaceEmoji: 1, PrivateConversations: 1,
	}
	if done.Contents != want || done.FinishedAt == nil || done.Failure != nil {
		t.Errorf("report = %+v, want the contents %+v", done, want)
	}

	found := w.channels(t)
	general, ideas := found["general-slack"], found["ideas"]
	if len(found) != 3 || general.Id == uuid.Nil || ideas.Id == uuid.Nil {
		t.Fatalf("channels = %v", found)
	}
	if general.Topic != "All of us 👋" || general.Description != "Talk about the work (https://example.com)" || general.ArchivedAt != nil || ideas.ArchivedAt == nil {
		t.Errorf("general = %+v, ideas = %+v", general, ideas)
	}
	if general.MemberCount != 1 || general.CreatedAt.Year() != 2021 {
		t.Errorf("general has %d members and is from %s", general.MemberCount, general.CreatedAt)
	}
	same(t, "general", w.history(t, general.Id), w.expectedGeneral(t, ideas.Id))
	same(t, "ideas", w.history(t, ideas.Id), []string{
		"2022-01-10 08:56:40.000100 Slackbot*:  [deleted]",
		"> 2022-01-10 09:13:20.000100 Ben: An answer to a message somebody deleted",
		"2022-01-10 10:20:00.000100 Carla*:  [deleted]",
		"> 2022-01-10 10:20:00.000100 Anna: An answer to something that is gone",
		"2022-01-10 13:06:40.000200 Anna: A quince <@" + w.standIn(t, "U0DORA") + "> in the garden",
	})
	pins, err := w.Chat.ListPins(t.Context(), w.anna.Principal(), w.space.Id, general.Id, nil, nil)
	if err != nil || len(pins.Items) != 1 || pins.Items[0].Body != "Who brings the cake?" || pins.Items[0].Pinned.By.Name != "Anna" {
		t.Errorf("pins = %+v, %v", pins.Items, err)
	}

	// Found through the search, with who said it and when.
	results, err := w.Chat.SearchMessages(t.Context(), w.anna.Principal(), w.space.Id, "quince", chat.SearchFilter{}, nil, nil, nil)
	if err != nil || len(results.Items) != 1 || results.Items[0].Message.Author.Name != "Anna" || results.Items[0].Message.CreatedAt.Year() != 2022 {
		t.Errorf("search = %+v, %v", results.Items, err)
	}

	// Nobody was disturbed, and whoever joins one of the channels has nothing to catch up on.
	if _, _, err := w.Chat.AddConversationMember(t.Context(), w.ben.Principal(), w.space.Id, general.Id, uuid.MustParse(w.member(t, "ben@example.com"))); err != nil {
		t.Fatal(err)
	}
	for _, who := range []*apptest.Person{w.anna, w.ben} {
		list, err := w.Chat.ListConversations(t.Context(), who.Principal(), w.space.Id, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, conversation := range list.Items {
			if own := conversation.Membership; own.LastReadSeq != conversation.LastSeq || own.MentionCount != 0 {
				t.Errorf("%s has read %s up to %d of %d, with %d mentions", who.Name, conversation.Name, own.LastReadSeq, conversation.LastSeq, own.MentionCount)
			}
		}
		activity, err := w.Chat.ListActivity(t.Context(), who.AccountID, w.space.Id, nil, nil, nil, nil)
		if err != nil || len(activity.Items) != 0 {
			t.Errorf("activity of %s = %+v, %v", who.Name, activity.Items, err)
		}
	}
	if n := w.Count(t, "select count(*) from river.river_job where kind not in ('import_step', 'import_report') and kind not like '%cleanup' and kind not like '%sweep' and kind not in ('space_purge', 'account_deletions_redo', 'reaction_keys', 'guest_expiry', 'conversation_purge', 'retention', 'space_domain_check')"); n != 0 {
		var kinds string
		_ = w.Owner(t).QueryRow(t.Context(), "select string_agg(distinct kind, ', ') from river.river_job").Scan(&kinds)
		t.Errorf("the import has set %d jobs in motion, among %s", n, kinds)
	}
	if n := w.Count(t, "select count(*) from mentions") + w.Count(t, "select count(*) from thread_subscriptions") + w.Count(t, "select count(*) from notifications"); n != 0 {
		t.Errorf("the import left %d mentions, followed threads and notifications", n)
	}
	members, err := w.Spaces.ListMembers(t.Context(), w.anna.Actor, w.space.Id, spaces.MemberFilter{}, nil, nil)
	if err != nil || len(members.Items) != 2 {
		t.Errorf("members = %+v, %v", members.Items, err)
	}
	if n := len(w.MainChannelMessages(t, main.Id)); n != 0 {
		t.Errorf("the main channel got %d messages", n)
	}

	// One email to who started it, the audit log, and nothing left of the archive or of what was not needed.
	apptest.Eventually(t, "the report", func() bool { return len(w.Outbox.Messages()) > 0 })
	reports := w.Outbox.Messages()
	if len(reports) != 1 || reports[0].To != "anna@example.com" || !strings.Contains(reports[0].Body, "Imported: 16 messages") ||
		!strings.Contains(reports[0].Body, "Not imported: 1 file;") || !strings.Contains(reports[0].Body, "/s/bakery/imports") {
		t.Errorf("reports = %+v", reports)
	}
	actions := w.audited(t)
	same(t, "audit log", actions, []string{
		`import.finished {"import": "` + id.String() + `", "members": 2, "channels": 2, "messages": 16, "standIns": 4}`,
		`import.started {"import": "` + id.String() + `", "channels": 2}`,
	})
	apptest.Eventually(t, "the archive to go", func() bool {
		return w.Count(t, "select count(*) from space_imports where object_key is not null") == 0
	})
	if keys, _, err := w.Deps.Store.List(t.Context(), chat.ImportArchives(w.space.Id)); err != nil || len(keys) != 0 {
		t.Errorf("archives = %v, %v", keys, err)
	}
	if n := w.Count(t, "select count(*) from import_people") + w.Count(t, "select count(*) from import_channels where pins <> '[]'"); n != 0 {
		t.Errorf("%d people of the workspace, and who pinned what, are still listed", n)
	}
}

func (w *workspace) MainChannelMessages(t *testing.T, channel uuid.UUID) []string {
	return w.history(t, channel)
}

func (w *workspace) standIn(t *testing.T, source string) string {
	t.Helper()
	var id uuid.UUID
	if err := w.Owner(t).QueryRow(t.Context(), "select member_id from imported_members where source_id = $1", source).Scan(&id); err != nil {
		t.Fatalf("stand-in of %s: %v", source, err)
	}
	return id.String()
}

func (w *workspace) audited(t *testing.T) []string {
	t.Helper()
	rows, err := w.Owner(t).Query(t.Context(), "select action || ' ' || data::text from audit_events where action like 'import.%' order by id desc")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var lines []string
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			t.Fatal(err)
		}
		lines = append(lines, line)
	}
	return lines
}

// An import that is stopped again and again, whose batches fail, and that two workers go on with at once, writes the same
// as one that runs through.
func TestAnImportGoesOnWhereItStopped(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	short := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)
	id := w.ready(t, short, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id)

	turns := 0
	w.steps(t, short, func(n int) {
		turns = n
		current := w.get(t, id)
		if current.Status != openapi.SpaceImportImporting {
			return
		}
		if n := len(w.channels(t)); n != 1 {
			t.Errorf("in the middle of the import, %d channels are visible", n)
		}
		// The pod dies in the middle of the next batch: nothing of it stays, and the job comes again.
		ctx, cancel := context.WithCancel(t.Context())
		dying := time.AfterFunc(time.Duration(n)*time.Millisecond, cancel)
		_ = short.Work(ctx, step(imports.StepArgs{SpaceID: w.space.Id, ImportID: id, Step: "write"}))
		dying.Stop()
		cancel()
		// Two at once: one of them finds that the other went on.
		failed := make(chan error, 2)
		for range 2 {
			go func() {
				failed <- short.Work(context.WithoutCancel(t.Context()), step(imports.StepArgs{SpaceID: w.space.Id, ImportID: id, Step: "write"}))
			}()
		}
		if err := errors.Join(<-failed, <-failed); err != nil {
			t.Errorf("two workers at once: %v", err)
		}
	})
	if turns < 3 {
		t.Fatalf("the import took %d turns, which is no test of going on", turns)
	}
	if done := w.get(t, id); done.Status != openapi.SpaceImportDone || done.Contents.Messages != 16 {
		t.Fatalf("the import is %+v", done)
	}
	found := w.channels(t)
	same(t, "general", w.history(t, found["general-slack"].Id), w.expectedGeneral(t, found["ideas"].Id))
	// The sequence follows the time, and so do the IDs, by which the search sorts.
	places := `with placed as (select conversation_id, coalesce(conversation_seq, seq) as place, created_at, id, deleted_at from messages
		where thread_root_id is null or conversation_seq is not null) `
	if n := w.Count(t, places+"select count(*) from placed"); n != 11+3 {
		t.Errorf("%d messages stand in the channels", n)
	}
	if n := w.Count(t, places+`select count(*) from placed a join placed b on b.conversation_id = a.conversation_id and b.place = a.place + 1
		where b.created_at < a.created_at or (b.id < a.id and b.deleted_at is null)`); n != 0 {
		t.Errorf("%d messages stand before an earlier one", n)
	}
}

func TestACancelledImportLeavesNothing(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	short := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)
	id := w.ready(t, short, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id)
	before, conversations := w.Count(t, "select count(*) from memberships"), w.Count(t, "select count(*) from conversations where not importing")
	w.steps(t, short, func(n int) {
		if n != 3 {
			return
		}
		if w.Count(t, "select count(*) from messages") == 0 || w.Count(t, "select count(*) from memberships") == before {
			t.Error("nothing was written before the import is cancelled")
		}
		cancelled, err := w.Imports.Cancel(t.Context(), w.anna.Principal(), w.space.Id, id)
		if err != nil || cancelled.Status != openapi.SpaceImportCancelling {
			t.Errorf("cancel = %+v, %v", cancelled, err)
		}
		// A second click changes nothing.
		if again, err := w.Imports.Cancel(t.Context(), w.anna.Principal(), w.space.Id, id); err != nil || again.Status != openapi.SpaceImportCancelling {
			t.Errorf("cancel again = %+v, %v", again, err)
		}
	})
	if ended := w.get(t, id); ended.Status != openapi.SpaceImportCancelled || ended.Contents != (openapi.SpaceImportContents{}) {
		t.Errorf("the import is %+v", ended)
	}
	for statement, want := range map[string]int{
		"select count(*) from memberships":                                before,
		"select count(*) from messages":                                   0,
		"select count(*) from reactions":                                  0,
		"select count(*) from message_search":                             0,
		"select count(*) from pinned_messages":                            0,
		"select count(*) from conversations":                              conversations,
		"select count(*) from imported_members":                           0,
		"select count(*) from import_people":                              0,
		"select count(*) from import_channels":                            0,
		"select count(*) from space_imports where object_key is not null": 0,
	} {
		if got := w.Count(t, statement); got != want {
			t.Errorf("%s = %d, want %d", statement, got, want)
		}
	}
	if keys, _, err := w.Deps.Store.List(t.Context(), chat.ImportArchives(w.space.Id)); err != nil || len(keys) != 0 {
		t.Errorf("archives = %v, %v", keys, err)
	}
	same(t, "audit log", w.audited(t), []string{
		`import.cancelled {"import": "` + id.String() + `"}`, `import.started {"import": "` + id.String() + `", "channels": 3}`,
	})
	// The space is free for the next one.
	w.ready(t, short, slacktest.Pack(t, slacktest.Files(t)))
}

func TestAStandInBecomesWhoeverConfirmedItsAddress(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	worker := imports.NewStepWorker(w.Imports, nil)
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id)
	w.steps(t, worker, nil)
	general := w.channels(t)["general-slack"]
	carla := uuid.MustParse(w.member(t, "carla@example.com"))

	// Only an owner sees the address, and nobody meets a stand-in where members are chosen.
	seen := func(who *apptest.Person) openapi.Member {
		t.Helper()
		member, err := w.Spaces.GetMember(t.Context(), who.Actor, w.space.Id, carla)
		if err != nil {
			t.Fatal(err)
		}
		return member
	}
	if member := seen(w.anna); member.Kind != openapi.MemberKindImported || member.Status != openapi.MemberStatusRemoved || member.Email == nil || *member.Email != "carla@example.com" {
		t.Errorf("an owner sees %+v", member)
	}
	if member := seen(w.ben); member.Email != nil || member.Name != "Carla" {
		t.Errorf("a member sees %+v", member)
	}
	if _, err := w.Spaces.UpdateMember(t.Context(), w.anna.Actor, w.space.Id, carla, openapi.MemberUpdate{Role: ptr(openapi.RoleAdmin)}); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a stand-in gets a role: %v", err)
	}
	if _, _, err := w.Chat.OpenDirectConversation(t.Context(), w.ben.Principal(), w.space.Id, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{carla}}); err == nil {
		t.Error("somebody writes to a stand-in")
	}

	// Somebody of the same name with another address is somebody else.
	other := w.Person(t, "carl")
	if joined := w.Join(t, w.anna, w.space, other); joined.Id == carla {
		t.Error("another address became the stand-in")
	}
	person := w.Person(t, "carla")
	joined := w.Join(t, w.anna, w.space, person)
	if joined.Id != carla || joined.Kind != openapi.MemberKindPerson || joined.Status != openapi.MemberStatusActive || joined.Name != "Carla" {
		t.Errorf("joined = %+v, want the stand-in %s", joined, carla)
	}
	replies := w.history(t, general.Id)
	if !slices.ContainsFunc(replies, func(line string) bool { return strings.HasSuffix(line, " Carla: Who brings the cake? [👍 2]") }) {
		t.Errorf("the messages of Carla are not hers: %v", replies)
	}
	if n := w.Count(t, "select count(*) from imported_members where email is not null"); n != 0 {
		t.Errorf("%d addresses are still kept", n)
	}
	// What she wrote is hers: she takes it back.
	if _, _, err := w.Chat.AddConversationMember(t.Context(), person.Principal(), w.space.Id, general.Id, carla); err != nil {
		t.Fatal(err)
	}
	results, err := w.Chat.SearchMessages(t.Context(), person.Principal(), w.space.Id, "cake", chat.SearchFilter{}, nil, nil, nil)
	if err != nil || len(results.Items) != 1 {
		t.Fatalf("search = %+v, %v", results.Items, err)
	}
	if err := w.Chat.DeleteMessage(t.Context(), person.Principal(), w.space.Id, general.Id, results.Items[0].Message.Id); err != nil {
		t.Errorf("she deletes her message: %v", err)
	}

	// A second import finds whoever the first one made, and the member she is now: nobody is there twice.
	standIns := w.Count(t, "select count(*) from memberships where kind = 'imported'")
	again := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, again, "general")
	w.steps(t, worker, nil)
	if n := w.Count(t, "select count(*) from memberships where kind = 'imported'"); n != standIns {
		t.Errorf("after a second import there are %d stand-ins, before it %d", n, standIns)
	}
	if report := w.get(t, again); report.Contents.Members != 3 {
		t.Errorf("the second import has %d members", report.Contents.Members)
	}
}

// Nobody has to invite whoever wrote in the workspace: joining through a proven domain gives them their messages as well.
func TestWhoeverJoinsThroughADomainBecomesTheirStandIn(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	worker := imports.NewStepWorker(w.Imports, nil)
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id)
	w.steps(t, worker, nil)
	standIn := uuid.MustParse(w.member(t, "carla@example.com"))
	domain, err := w.Spaces.AddDomain(t.Context(), w.anna.Actor, w.space.Id, openapi.SpaceDomainCreate{Domain: "example.com"})
	if err != nil {
		t.Fatal(err)
	}
	w.DNS.Set(domain.Record.Name, domain.Record.Value)
	if _, err := w.Spaces.CheckDomain(t.Context(), w.anna.Actor, w.space.Id, domain.Id); err != nil {
		t.Fatal(err)
	}

	joins := func(name string) openapi.Member {
		t.Helper()
		accepted, err := w.Spaces.Join(t.Context(), w.Person(t, name).Actor, w.space.Id)
		if err != nil {
			t.Fatalf("%s joins: %v", name, err)
		}
		return accepted.Member
	}
	if other := joins("carl"); other.Id == standIn {
		t.Error("another address became the stand-in")
	}
	carla := joins("carla")
	if carla.Id != standIn || carla.Kind != openapi.MemberKindPerson || carla.Status != openapi.MemberStatusActive || carla.Role != openapi.RoleMember {
		t.Errorf("joined = %+v, want the stand-in %s", carla, standIn)
	}
	if n := w.Count(t, "select count(*) from messages where author_id = $1", standIn); n == 0 {
		t.Error("no message is hers")
	}
	if n := w.Count(t, "select count(*) from imported_members where email = 'carla@example.com'"); n != 0 {
		t.Error("the address of the stand-in is still kept")
	}
}

func TestSomebodyWhoCameBackKeepsTheirMembership(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	carla := w.Person(t, "carla")
	first := w.Join(t, w.anna, w.space, carla)
	if err := w.Spaces.RemoveMember(t.Context(), carla.Actor, w.space.Id, first.Id, false); err != nil {
		t.Fatal(err)
	}
	worker := imports.NewStepWorker(w.Imports, nil)
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id, "general")
	w.steps(t, worker, nil)
	if again := w.Join(t, w.anna, w.space, carla); again.Id != first.Id {
		t.Errorf("came back as %s, was %s", again.Id, first.Id)
	}
	if n := w.Count(t, "select count(*) from imported_members where email = 'carla@example.com'"); n != 0 {
		t.Error("the address of the stand-in is still kept")
	}
}

func TestAReactivatedMemberNeedsNoStandIn(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	carla := w.Join(t, w.anna, w.space, w.Person(t, "carla"))
	set := func(status openapi.MemberUpdateStatus) {
		t.Helper()
		if _, err := w.Spaces.UpdateMember(t.Context(), w.anna.Actor, w.space.Id, carla.Id, openapi.MemberUpdate{Status: &status}); err != nil {
			t.Fatal(err)
		}
	}
	set(openapi.MemberUpdateStatusDeactivated)
	worker := imports.NewStepWorker(w.Imports, nil)
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id, "general")
	w.steps(t, worker, nil)
	addresses := "select count(*) from imported_members where email = 'carla@example.com'"
	if n := w.Count(t, addresses); n != 1 {
		t.Fatalf("%d stand-ins for the deactivated member", n)
	}
	set(openapi.MemberUpdateStatusActive)
	if n := w.Count(t, addresses); n != 0 {
		t.Error("the address of the stand-in is still kept")
	}

	// While another import still writes: cancelled, it takes away the stand-in that has no address any more.
	set(openapi.MemberUpdateStatusDeactivated)
	standIns := "select count(*) from memberships where kind = 'imported'"
	before := w.Count(t, standIns)
	short := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)
	id = w.ready(t, short, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id, "general")
	w.steps(t, short, func(n int) {
		if n != 1 {
			return
		}
		if n := w.Count(t, addresses); n != 1 {
			t.Errorf("%d stand-ins for the member who is deactivated again", n)
		}
		set(openapi.MemberUpdateStatusActive)
		if _, err := w.Imports.Cancel(t.Context(), w.anna.Principal(), w.space.Id, id); err != nil {
			t.Error(err)
		}
	})
	if ended := w.get(t, id); ended.Status != openapi.SpaceImportCancelled {
		t.Errorf("the import is %s", ended.Status)
	}
	if n := w.Count(t, standIns); n != before {
		t.Errorf("%d stand-ins are left, before the import there were %d", n, before)
	}
}

func ptr[T any](value T) *T { return &value }

// packed is an archive whose directory claims what a test wants.
func packed(t *testing.T, claim map[string]uint64) []byte {
	t.Helper()
	var out bytes.Buffer
	archive := zip.NewWriter(&out)
	for name, content := range map[string]string{"users.json": "[]", "channels.json": `[{"id": "C1", "name": "big"}]`} {
		file, err := archive.Create(name)
		if err == nil {
			_, err = io.WriteString(file, content)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	for name, size := range claim {
		file, err := archive.CreateRaw(&zip.FileHeader{Name: name, Method: zip.Deflate, CompressedSize64: 2, UncompressedSize64: size, CRC32: crc32.ChecksumIEEE(nil)})
		if err == nil {
			_, err = file.Write([]byte{3, 0})
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

type scanner func(content string) clamav.Verdict

func (s scanner) Scan(_ context.Context, r io.Reader) (clamav.Result, error) {
	content, err := io.ReadAll(r)
	return clamav.Result{Verdict: s(string(content)), Name: "Test.Malware"}, err
}

func TestWhatCannotBeImportedChangesNothing(t *testing.T) {
	t.Parallel()
	bomb := map[string]uint64{}
	for i := range 400 {
		bomb[fmt.Sprintf("big/2020-%02d-%02d.json", i/28+1, i%28+1)] = 60 << 20
	}
	infected := slacktest.Files(t)
	infected["ideas/2022-01-11.json"] = `["MALWARE"]`
	crowded := slacktest.Files(t)
	strangers := make([]string, 20)
	for i := range strangers {
		strangers[i] = fmt.Sprintf(`{"type": "message", "user": "UNEW%d", "ts": "16417000%02d.000100", "text": "hello"}`, i, i)
	}
	crowded["ideas/2022-01-11.json"] = "[" + strings.Join(strangers, ",") + "]"
	// Who began a thread that is left out itself is needed for its place.
	begun := slacktest.Files(t)
	for i := range strangers {
		strangers[i] = fmt.Sprintf(`{"type": "message", "subtype": "channel_join", "user": "UNEW%d", "ts": "16417000%02d.000100", "thread_ts": "16417000%02d.000100"}`, i, i, i)
	}
	begun["ideas/2022-01-11.json"] = "[" + strings.Join(strangers, ",") + "]"
	for name, c := range map[string]struct {
		archive []byte
		want    openapi.SpaceImportFailure
	}{
		"no archive":              {[]byte("a text"), openapi.SpaceImportNoExport},
		"another archive":         {slacktest.Pack(t, map[string]string{"notes.txt": "x"}), openapi.SpaceImportNoExport},
		"unpacks to far too much": {packed(t, bomb), openapi.SpaceImportTooLarge},
		"names far too many":      {slacktest.Pack(t, crowded), openapi.SpaceImportTooLarge},
		"names them for a place":  {slacktest.Pack(t, begun), openapi.SpaceImportTooLarge},
		"malware":                 {slacktest.Pack(t, infected), openapi.SpaceImportInfected},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newWorkspace(t)
			worker := imports.NewStepWorker(w.Imports, scanner(func(content string) clamav.Verdict {
				if strings.Contains(content, "MALWARE") {
					return clamav.Infected
				}
				return clamav.Clean
			})).WithPeople(20)
			id := w.upload(t, c.archive).Id
			w.complete(t, id)
			w.steps(t, worker, nil)
			ended := w.get(t, id)
			if ended.Status != openapi.SpaceImportFailed || ended.Failure == nil || *ended.Failure != c.want {
				t.Errorf("the import is %s (%v), want %s", ended.Status, ended.Failure, c.want)
			}
			if n := w.Count(t, "select count(*) from import_people") + w.Count(t, "select count(*) from import_channels"); n != 0 {
				t.Errorf("%d people and channels are still listed", n)
			}
			if n := len(w.audited(t)); n != 0 {
				t.Errorf("the audit log has %d entries about an import that never began", n)
			}
			if n := w.Count(t, "select count(*) from river.river_job where kind = 'import_report'"); n != 1 {
				t.Errorf("%d emails tell the owner, who may have left the page", n)
			}
			if _, err := w.Imports.Cancel(t.Context(), w.anna.Principal(), w.space.Id, id); !apptest.Refused(err, apierror.CodeImportMovedOn) {
				t.Errorf("cancel after the end: %v", err)
			}
		})
	}
}

func TestAnImportThatCannotGoOnIsRemoved(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	short := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)
	id := w.ready(t, short, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id)
	args := imports.StepArgs{SpaceID: w.space.Id, ImportID: id, Step: "write"}
	if err := short.Work(t.Context(), step(args)); err != nil {
		t.Fatal(err)
	}
	// Something the import cannot get past: every attempt fails, and the last one gives up.
	w.SQL(t, "alter table messages add constraint messages_test_stop check (body not like '%bakery%') not valid")
	last := step(args)
	last.Attempt = last.MaxAttempts
	for range 5 {
		if err := short.Work(t.Context(), last); err != nil {
			break
		}
	}
	w.SQL(t, "alter table messages drop constraint messages_test_stop")
	if current := w.get(t, id); current.Status != openapi.SpaceImportCancelling || current.Failure == nil || *current.Failure != openapi.SpaceImportError {
		t.Fatalf("the import is %+v", current)
	}
	w.steps(t, short, nil)
	if ended := w.get(t, id); ended.Status != openapi.SpaceImportFailed {
		t.Errorf("the import is %s", ended.Status)
	}
	if n := w.Count(t, "select count(*) from messages") + w.Count(t, "select count(*) from memberships where kind = 'imported'"); n != 0 {
		t.Errorf("%d messages and stand-ins are left", n)
	}
	if n := w.Count(t, "select count(*) from river.river_job where kind = 'import_report'"); n != 1 {
		t.Errorf("%d reports", n)
	}
	same(t, "audit log", w.audited(t), []string{
		`import.failed {"import": "` + id.String() + `", "reason": "error"}`, `import.started {"import": "` + id.String() + `", "channels": 3}`,
	})
}

// An import whose jobs take their process with them is given up instead of coming again and again: each time it would end
// the work of every other Space as well.
func TestAnImportThatEndsItsWorkerIsGivenUp(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	id := w.upload(t, slacktest.Pack(t, slacktest.Files(t))).Id
	w.complete(t, id)
	turn := func(worker *imports.StepWorker, name string) (died bool) {
		t.Helper()
		defer func() { died = recover() != nil }()
		if err := worker.Work(t.Context(), step(imports.StepArgs{SpaceID: w.space.Id, ImportID: id, Step: name})); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		return false
	}
	reports := func() int {
		t.Helper()
		return w.Count(t, "select count(*) from river.river_job where kind = 'import_report'")
	}
	dying := imports.NewStepWorker(w.Imports, scanner(func(string) clamav.Verdict { panic("out of memory") }))
	healthy := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)

	// Once is no reason: the next turn goes on, and with its end the lost one is forgotten.
	if !turn(dying, "check") || turn(healthy, "check") {
		t.Fatal("the wrong worker died")
	}
	w.steps(t, healthy, nil)
	w.choose(t, id)
	// What a killed process leaves behind is a turn without an end.
	w.SQL(t, "update space_imports set open_turns = 1")
	turn(healthy, "write")
	if current, n := w.get(t, id), w.Count(t, "select open_turns from space_imports"); current.Status != openapi.SpaceImportImporting || n != 0 {
		t.Errorf("after a turn that ended the import is %s, with %d lost turns", current.Status, n)
	}
	// Twice in a row is one.
	w.SQL(t, "update space_imports set open_turns = 2")
	turn(healthy, "write")
	if current := w.get(t, id); current.Status != openapi.SpaceImportCancelling || current.Failure == nil || *current.Failure != openapi.SpaceImportError || reports() != 0 {
		t.Fatalf("after two lost turns the import is %+v", current)
	}
	w.steps(t, healthy, nil)
	if ended := w.get(t, id); ended.Status != openapi.SpaceImportFailed || reports() != 1 {
		t.Errorf("the import is %s, %d emails say so", ended.Status, reports())
	}
	if n := w.Count(t, "select count(*) from messages") + w.Count(t, "select count(*) from memberships where kind = 'imported'"); n != 0 {
		t.Errorf("%d messages and stand-ins are left", n)
	}

	// The same while the archive is read.
	id = w.upload(t, slacktest.Pack(t, slacktest.Files(t))).Id
	w.complete(t, id)
	for range 2 {
		if !turn(dying, "check") {
			t.Fatal("the worker did not die")
		}
	}
	if current := w.get(t, id); current.Status != openapi.SpaceImportChecking {
		t.Errorf("before the third turn the import is %s", current.Status)
	}
	if turn(dying, "check") {
		t.Error("a third turn read the archive")
	}
	if ended := w.get(t, id); ended.Status != openapi.SpaceImportFailed || ended.Failure == nil || *ended.Failure != openapi.SpaceImportError || reports() != 2 {
		t.Errorf("after two lost turns the import is %+v, %d emails", ended, reports())
	}
}

// A few kilobytes can become a hundred messages each. How many of them one transaction writes goes by what they become.
func TestMessagesThatMultiplyAreWrittenOneByOne(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	const messages, mentions = 4, 4000
	said := make([]string, messages)
	for i := range said {
		said[i] = fmt.Sprintf(`{"type": "message", "user": "U1", "ts": "1700000000.00010%d", "text": "%s"}`, i, strings.Repeat("<@U2>", mentions))
	}
	archive := slacktest.Pack(t, map[string]string{
		"users.json":           `[{"id": "U1", "name": "one"}, {"id": "U2", "name": "two"}]`,
		"channels.json":        `[{"id": "C1", "name": "loud"}]`,
		"loud/2023-11-14.json": "[" + strings.Join(said, ",") + "]",
	})
	if len(archive) > 4<<10 {
		t.Fatalf("the archive has %d bytes", len(archive))
	}
	// Each batch ends the turn, so that the turns count the batches. As many messages as here fit into one by their number.
	worker := imports.NewStepWorker(w.Imports, nil).WithBatches(200, 0)
	id := w.ready(t, worker, archive)
	w.choose(t, id)
	var written []int
	w.steps(t, worker, func(int) {
		written = append(written, w.Count(t, "select coalesce(sum(imported), 0) from import_channels"))
	})
	if want := []int{1, 2, 3, 4}; !slices.Equal(written[:min(len(written), messages)], want) {
		t.Errorf("after each turn %v messages are written, want %v", written, want)
	}
	// Five characters of the export are a token of 39 here.
	if n := w.Count(t, "select count(*) from messages"); n < messages*mentions*39/chat.MaxMessageLength {
		t.Errorf("%d messages of the export became %d", messages, n)
	}
	if done := w.get(t, id); done.Status != openapi.SpaceImportDone || done.Contents.Messages != messages {
		t.Errorf("the import is %+v", done)
	}
}

// The people and the channels are stored a batch at a time. A check that died between two of them begins again.
func TestACheckThatDiedInTheListsBeginsAgain(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	worker := imports.NewStepWorker(w.Imports, nil)
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	contents := w.get(t, id).Contents
	w.SQL(t, "update space_imports set status = 'checking', listed = false")
	w.SQL(t, "delete from import_people where source_id = 'U0BEN'")
	if err := worker.Work(t.Context(), step(imports.StepArgs{SpaceID: w.space.Id, ImportID: id, Step: "check"})); err != nil {
		t.Fatal(err)
	}
	if again := w.get(t, id); again.Status != openapi.SpaceImportReady || again.Contents != contents {
		t.Errorf("the import is %s with %+v, want %+v", again.Status, again.Contents, contents)
	}
}

// Two checks at once, because the cleanup took the first one for lost: the second one, which looked at the import before
// the first stored its lists, leaves them alone and stops.
func TestASecondCheckLeavesTheListsAlone(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	id := w.upload(t, slacktest.Pack(t, slacktest.Files(t))).Id
	w.complete(t, id)
	check := step(imports.StepArgs{SpaceID: w.space.Id, ImportID: id, Step: "check"})
	// The first one gets as far as the first message, and dies there.
	first := imports.NewStepWorker(w.Imports, scanner(func(content string) clamav.Verdict {
		if strings.Contains(content, `"ts"`) {
			panic("out of memory")
		}
		return clamav.Clean
	}))
	begun := false
	second := imports.NewStepWorker(w.Imports, scanner(func(string) clamav.Verdict {
		if !begun {
			begun = true
			func() {
				defer func() { _ = recover() }()
				_ = first.Work(t.Context(), check)
				t.Error("the first check did not die")
			}()
			w.SQL(t, "update import_people set name = 'first'")
		}
		return clamav.Clean
	}))
	if err := second.Work(t.Context(), check); err != nil {
		t.Fatal(err)
	}
	if n := w.Count(t, "select count(*) from import_people where name = 'first'"); n != 6 {
		t.Errorf("%d people of the first check are left, want 6", n)
	}
	if current := w.get(t, id); current.Status != openapi.SpaceImportChecking {
		t.Errorf("the import is %s", current.Status)
	}
	w.steps(t, imports.NewStepWorker(w.Imports, nil), nil)
	if current := w.get(t, id); current.Status != openapi.SpaceImportReady || current.Contents.Messages != 16 || current.Contents.Channels != 3 {
		t.Errorf("in the end the import is %+v", current)
	}
}

func TestTheChoiceOfTheOwner(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	worker := imports.NewStepWorker(w.Imports, nil)
	w.Channel(t, w.ben, w.space, "taken")
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	start := func(channels ...openapi.ImportChannelChoice) error {
		_, err := w.Imports.Start(t.Context(), w.anna.Principal(), w.space.Id, id, openapi.SpaceImportSelection{Channels: channels})
		return err
	}
	for name, c := range map[string]struct {
		channels []openapi.ImportChannelChoice
		fields   []string
	}{
		"nothing":            {nil, []string{"channels: required"}},
		"unknown channel":    {[]openapi.ImportChannelChoice{{Id: "C0NONE", Name: "x"}}, []string{"channels.0.id: invalid"}},
		"twice":              {[]openapi.ImportChannelChoice{{Id: "C0IDEAS", Name: "x"}, {Id: "C0IDEAS", Name: "y"}}, []string{"channels.1.id: invalid"}},
		"one name for two":   {[]openapi.ImportChannelChoice{{Id: "C0IDEAS", Name: "x"}, {Id: "C0QUIET", Name: "x"}}, []string{"channels.1.name: taken"}},
		"name of the space":  {[]openapi.ImportChannelChoice{{Id: "C0IDEAS", Name: "taken"}}, []string{"channels.0.name: taken"}},
		"name with spaces":   {[]openapi.ImportChannelChoice{{Id: "C0IDEAS", Name: "Big Ideas"}}, []string{"channels.0.name: invalid"}},
		"a channel unlisted": {[]openapi.ImportChannelChoice{{Id: "C0\x00", Name: "x"}}, []string{"channels.0.id: invalid"}},
	} {
		if err := start(c.channels...); !apptest.Refused(err, apierror.CodeInvalidRequest, c.fields...) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := start(openapi.ImportChannelChoice{Id: "C0IDEAS", Name: "garden"}, openapi.ImportChannelChoice{Id: "C0QUIET", Name: "quiet"}); err != nil {
		t.Fatal(err)
	}
	if err := start(openapi.ImportChannelChoice{Id: "C0IDEAS", Name: "garden"}); !apptest.Refused(err, apierror.CodeImportMovedOn) {
		t.Errorf("started twice: %v", err)
	}
	// Somebody takes the name while the import runs.
	w.Channel(t, w.ben, w.space, "garden")
	w.steps(t, worker, nil)
	found := w.channels(t)
	if found["garden-slack"].Id == uuid.Nil || found["quiet"].Id == uuid.Nil {
		t.Errorf("channels = %v", found)
	}
	channels, err := w.Imports.ListChannels(t.Context(), w.anna.Principal(), w.space.Id, id, nil, nil)
	if err != nil || len(channels.Items) != 2 || channels.Items[0].Name != "garden-slack" || *channels.Items[0].ConversationId != found["garden-slack"].Id {
		t.Errorf("report = %+v, %v", channels.Items, err)
	}
	// A channel that is not part of the import is named, not linked.
	if history := strings.Join(w.history(t, found["garden-slack"].Id), "\n"); strings.Contains(history, "<#") {
		t.Errorf("history = %s", history)
	}
	// Anna and Ben wrote there. Whom they mention or answer is here as well, and counts for nothing.
	if contents := w.get(t, id).Contents; contents.Members != 2 || contents.StandIns != 0 || w.Count(t, "select count(*) from memberships where kind = 'imported'") == 0 {
		t.Errorf("the report names %d members and %d others", contents.Members, contents.StandIns)
	}
}

// The messages of an import are years old. A space that deletes what is older than a period would take them within the
// hour, so its channels keep them until an owner says otherwise (docs/specification.md 3.34, 3.35).
func TestASpaceThatDeletesOldMessagesKeepsWhatAnImportBrings(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	worker, short := imports.NewStepWorker(w.Imports, nil), imports.NewStepWorker(w.Imports, nil).WithBatches(1, 0)
	old, young := time.Now().AddDate(-2, 0, 0), time.Now().Add(-time.Hour)
	entry := func(at time.Time, text, more string) string {
		return fmt.Sprintf(`{"type": "message", "user": "U0CARLA", "ts": "%d.000100", "text": %q%s}`, at.Unix(), text, more)
	}
	files := map[string]string{
		"users.json":    slacktest.Files(t)["users.json"],
		"channels.json": `[{"id": "C0TEAM", "name": "team", "created": 1614800000}]`,
		"team/" + old.UTC().Format(time.DateOnly) + ".json": "[" +
			entry(old, "The <https://harvest.example/barn|barn> is full", "") + "," + entry(old.Add(time.Minute), "Who counts the apples?", "") + "]",
		"team/" + young.UTC().Format(time.DateOnly) + ".json": "[" +
			entry(young, "I do", fmt.Sprintf(`, "thread_ts": "%d.000100"`, old.Add(time.Minute).Unix())) + "," + entry(young.Add(time.Minute), "All counted", "") + "]",
	}
	everything := []string{"The [barn](https://harvest.example/barn) is full", "Who counts the apples?", "> I do", "All counted"}
	left := []string{"-", "> I do", "All counted"}

	known := w.channels(t)
	// bring imports the channel once more and returns it. between runs after each turn of the writing.
	bring := func(worker *imports.StepWorker, between func(int)) openapi.Conversation {
		t.Helper()
		id := w.ready(t, worker, slacktest.Pack(t, files))
		w.choose(t, id)
		w.steps(t, worker, between)
		for name, channel := range w.channels(t) {
			if _, before := known[name]; !before {
				known[name] = channel
				return channel
			}
		}
		t.Fatalf("the import is %s and brought no channel", w.get(t, id).Status)
		return openapi.Conversation{}
	}
	period := func(set string) {
		t.Helper()
		w.SQL(t, "update spaces set "+set+" where id = $1", w.space.Id)
	}
	expire := func() {
		t.Helper()
		job := &river.Job[chat.SpaceRetentionArgs]{JobRow: &rivertype.JobRow{Attempt: 1}, Args: chat.SpaceRetentionArgs{SpaceID: w.space.Id}}
		if err := chat.NewSpaceRetentionWorker(w.Chat).Work(t.Context(), job); err != nil {
			t.Fatalf("retention: %v", err)
		}
	}
	bodies := func(channel openapi.Conversation) []string {
		t.Helper()
		var lines []string
		for _, line := range w.history(t, channel.Id) {
			_, body, _ := strings.Cut(line, "Carla*: ")
			if strings.HasSuffix(line, "[deleted]") {
				body = "-"
			}
			if strings.HasPrefix(line, "> ") {
				body = "> " + body
			}
			lines = append(lines, body)
		}
		return lines
	}

	// A period for direct messages alone is none for channels.
	period("direct_retention_days = 30, direct_retention_from = now() - interval '1 day'")
	follows := bring(worker, nil)
	period("channel_retention_days = 30, channel_retention_from = now() + interval '3 days'")
	ahead := bring(worker, nil)
	period("channel_retention_days = null, channel_retention_from = null")
	turns := 0
	meanwhile := bring(short, func(int) {
		if turns++; turns == 2 {
			period("channel_retention_days = 30, channel_retention_from = now() - interval '1 day'")
		}
	})
	if turns < 3 {
		t.Fatalf("the import took %d turns, and the period came after it", turns)
	}
	inEffect := bring(worker, nil)

	// Found by their link before anything goes, without waiting for the job that looks through the index.
	links, err := w.Chat.SearchMessages(t.Context(), w.anna.Principal(), w.space.Id, "barn", chat.SearchFilter{ConversationID: &follows.Id, HasLink: true}, nil, nil, nil)
	if err != nil || len(links.Items) != 1 {
		t.Errorf("messages with a link = %+v, %v", links.Items, err)
	}
	if none, err := w.Chat.SearchMessages(t.Context(), w.anna.Principal(), w.space.Id, "apples", chat.SearchFilter{ConversationID: &follows.Id, HasLink: true}, nil, nil, nil); err != nil || len(none.Items) != 0 {
		t.Errorf("messages without a link are found as some with one: %+v, %v", none.Items, err)
	}
	if n := w.Count(t, "select count(*) from message_search where has_link is null"); n != 0 {
		t.Errorf("of %d imported messages nobody knows whether they have a link", n)
	}

	expire()
	if follows.Retention != nil {
		t.Errorf("without a period of the space, the channel has %+v", follows.Retention)
	}
	same(t, "the channel that follows the space", bodies(follows), left)
	for name, channel := range map[string]openapi.Conversation{"ahead": ahead, "set while the import wrote": meanwhile, "in effect": inEffect} {
		if own := channel.Retention; own == nil || !own.Own || own.Days != nil || own.Next != nil {
			t.Errorf("period %s: the channel has %+v, want to keep everything", name, own)
		}
		same(t, "period "+name, bodies(channel), everything)
	}
	// The audit log and the email say it, also where the preview could not.
	for what, query := range map[string]string{
		"audit log": "select string_agg(coalesce(data->>'keptForever', '-'), ' ' order by id) from audit_events where action = 'import.finished'",
		"emails":    "select string_agg(coalesce(args->>'keptForever', '-'), ' ' order by id) from river.river_job where kind = 'import_report'",
	} {
		var said string
		if err := w.Owner(t).QueryRow(t.Context(), query).Scan(&said); err != nil || said != "- true true true" {
			t.Errorf("%s: kept forever = %q, %v", what, said, err)
		}
	}
	var delay float64
	if err := w.Owner(t).QueryRow(t.Context(), "select nacho_retention_delay()").Scan(&delay); err != nil || delay != 0 {
		t.Errorf("retention is %f seconds behind, %v", delay, err)
	}

	// An owner lets one of them follow the space: like every shorter period, that waits for seven days.
	state, err := w.Spaces.PutChannelRetention(t.Context(), w.anna.Actor, w.space.Id, inEffect.Id, &inEffect.Etag, openapi.ConversationRetentionUpdate{})
	if err != nil || state.Retention == nil || state.Retention.Days != nil || state.Retention.Next == nil || state.Retention.Next.Own {
		t.Fatalf("back to the period of the space: %+v, %v", state.Retention, err)
	}
	expire()
	same(t, "a channel that will follow the space", bodies(inEffect), everything)
	w.SQL(t, "update conversations set retention_from = now() - interval '1 second' where id = $1", inEffect.Id)
	expire()
	same(t, "a channel that follows the space again", bodies(inEffect), left)
}

// An imported channel is open like any new one. Once only certain people may post in it, nobody does so for having written
// there before: a stand-in is no member of the channel and cannot be named, and whoever becomes one by joining the space
// waits to be named like everybody else (docs/specification.md 3.5, 3.34).
func TestWhoMayPostInAnImportedChannel(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	w.SQL(t, "update spaces set channel_retention_days = 30, channel_retention_from = now() - interval '1 day' where id = $1", w.space.Id)
	worker := imports.NewStepWorker(w.Imports, nil)
	id := w.ready(t, worker, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id, "general")
	w.steps(t, worker, nil)
	channel := w.channels(t)["general-slack"]
	carla := uuid.MustParse(w.member(t, "carla@example.com"))

	posters := func(when, want string) {
		t.Helper()
		list, err := w.Chat.ListConversationMembers(t.Context(), w.anna.Principal(), w.space.Id, channel.Id, nil, nil, true)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, one := range list.Items {
			name := one.Member.Name
			if *one.NamedPoster {
				name += "*"
			}
			names = append(names, name)
		}
		if got := strings.Join(names, " "); got != want {
			t.Errorf("%s, %q may post, want %q", when, got, want)
		}
	}
	update := func(change openapi.ConversationUpdate) openapi.Conversation {
		t.Helper()
		current := w.Conversation(t, w.anna, w.space, channel.Id)
		changed, err := w.Chat.UpdateConversation(t.Context(), w.anna.Principal(), w.space.Id, channel.Id, &current.Etag, change)
		if err != nil {
			t.Fatal(err)
		}
		return changed
	}
	join := func(who *apptest.Person, memberID uuid.UUID) {
		t.Helper()
		if _, _, err := w.Chat.AddConversationMember(t.Context(), who.Principal(), w.space.Id, channel.Id, memberID); err != nil {
			t.Fatal(err)
		}
	}
	ben := uuid.MustParse(w.member(t, "ben@example.com"))

	if *channel.PostingRestricted || *channel.RepliesRestricted {
		t.Errorf("the import restricts who writes in its channel: %+v", channel)
	}
	posters("after the import", "Anna")
	join(w.ben, ben)
	w.Say(t, w.ben, w.space, channel.Id, "so this is where it went")

	// A default channel, so that whoever joins the space lands in it.
	changed := update(openapi.ConversationUpdate{Default: ptr(true), PostingRestricted: ptr(true), RepliesRestricted: ptr(true)})
	if own := changed.Retention; !*changed.PostingRestricted || own == nil || !own.Own || own.Days != nil {
		t.Errorf("restricted: %t, and the channel keeps its messages for %+v, want forever", *changed.PostingRestricted, own)
	}
	if _, err := w.Chat.AddChannelPoster(t.Context(), w.anna.Principal(), w.space.Id, channel.Id, carla); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a stand-in is named: %v", err)
	}
	posters("while Carla is a stand-in", "Anna")

	person := w.Person(t, "carla")
	if joined := w.Join(t, w.anna, w.space, person); joined.Id != carla {
		t.Fatalf("joined as %s, want the stand-in %s", joined.Id, carla)
	}
	say := func() error {
		_, _, err := w.Chat.CreateMessage(t.Context(), person.Principal(), w.space.Id, channel.Id, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: "hello"})
		return err
	}
	if own := w.Conversation(t, person, w.space, channel.Id).Membership; own == nil || *own.CanPost || *own.CanReply {
		t.Errorf("the author of imported messages belongs to the channel with %+v", own)
	}
	if err := say(); !apptest.Refused(err, apierror.CodePostingRestricted) {
		t.Errorf("the author of imported messages posts: %v", err)
	}
	posters("once Carla joined", "Anna")
	if _, err := w.Chat.AddChannelPoster(t.Context(), w.anna.Principal(), w.space.Id, channel.Id, carla); err != nil {
		t.Fatal(err)
	}
	posters("once Carla is named", "Anna Carla*")
	if err := say(); err != nil {
		t.Errorf("Carla is named and cannot post: %v", err)
	}
}

func TestASpaceImportsOneWorkspaceAtATime(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	create := func() (openapi.SpaceImportUpload, error) {
		return w.Imports.Create(t.Context(), w.anna.Principal(), w.space.Id, "en", openapi.SpaceImportCreate{Name: "export.zip", Size: 10})
	}
	for name, body := range map[string]openapi.SpaceImportCreate{
		"name: required": {Name: "\u200b", Size: 10}, "size: invalid": {Name: "x.zip", Size: imports.MaxArchiveSize + 1},
	} {
		if _, err := w.Imports.Create(t.Context(), w.anna.Principal(), w.space.Id, "en", body); !apptest.Refused(err, apierror.CodeInvalidRequest, name) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for n := range imports.MaxPerSpaceAndDay {
		created, err := create()
		if err != nil {
			t.Fatalf("import %d: %v", n+1, err)
		}
		if _, err := create(); !apptest.Refused(err, apierror.CodeImportRunning) {
			t.Errorf("a second import at the same time: %v", err)
		}
		// Nothing has arrived.
		if _, err := w.Imports.Complete(t.Context(), w.anna.Principal(), w.space.Id, created.Import.Id); !apptest.Refused(err, apierror.CodeUploadIncomplete) {
			t.Errorf("confirmed without an upload: %v", err)
		}
		if cancelled, err := w.Imports.Cancel(t.Context(), w.anna.Principal(), w.space.Id, created.Import.Id); err != nil || cancelled.Status != openapi.SpaceImportCancelled {
			t.Fatalf("cancel = %+v, %v", cancelled, err)
		}
	}
	var refused *apierror.Error
	if _, err := create(); !errors.As(err, &refused) || refused.Code != apierror.CodeRateLimited || refused.RetryAfter <= 23*time.Hour {
		t.Errorf("one more within the day: %v", err)
	}
	list, err := w.Imports.List(t.Context(), w.anna.Principal(), w.space.Id, nil, ptr(4))
	if err != nil || len(list.Items) != 4 || list.NextCursor == nil {
		t.Fatalf("list = %+v, %v", list, err)
	}
	rest, err := w.Imports.List(t.Context(), w.anna.Principal(), w.space.Id, list.NextCursor, nil)
	if err != nil || len(rest.Items) != imports.MaxPerSpaceAndDay-4 || rest.NextCursor != nil {
		t.Errorf("rest = %+v, %v", rest, err)
	}
}

func TestTheCleanupOfImports(t *testing.T) {
	t.Parallel()
	w := newWorkspace(t)
	worker := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)
	cleanup := func() {
		t.Helper()
		if err := imports.NewCleanupWorker(w.Imports).Work(t.Context(), &river.Job[imports.CleanupArgs]{JobRow: &rivertype.JobRow{}}); err != nil {
			t.Fatal(err)
		}
	}
	stored := func() int {
		t.Helper()
		keys, _, err := w.Deps.Store.List(t.Context(), chat.ImportArchives(w.space.Id))
		if err != nil {
			t.Fatal(err)
		}
		return len(keys)
	}
	archive := slacktest.Pack(t, slacktest.Files(t))

	// An archive that never was confirmed.
	id := w.upload(t, archive).Id
	cleanup()
	if current := w.get(t, id); current.Status != openapi.SpaceImportUploading || stored() != 1 {
		t.Errorf("an upload under way was cleaned up: %+v", current)
	}
	w.SQL(t, "update space_imports set created_at = now() - interval '25 hours', updated_at = now() - interval '25 hours'")
	cleanup()
	if current := w.get(t, id); current.Status != openapi.SpaceImportFailed || *current.Failure != openapi.SpaceImportExpired || stored() != 0 {
		t.Errorf("an old upload is %+v with %d archives", current, stored())
	}

	// One the owner never chose from.
	id = w.ready(t, worker, archive)
	w.SQL(t, "update space_imports set created_at = now() - interval '6 days', updated_at = now() - interval '6 days'")
	cleanup()
	if current := w.get(t, id); current.Status != openapi.SpaceImportReady || stored() != 1 {
		t.Errorf("after six days the import is %+v", current)
	}
	w.SQL(t, "update space_imports set created_at = now() - interval '7 days'")
	cleanup()
	if current := w.get(t, id); current.Status != openapi.SpaceImportFailed || *current.Failure != openapi.SpaceImportExpired || stored() != 0 {
		t.Errorf("after seven days the import is %+v", current)
	}

	// One that has lost its job goes on, once.
	id = w.ready(t, worker, archive)
	w.choose(t, id)
	w.SQL(t, "update river.river_job set state = 'completed', finalized_at = now() where kind = 'import_step'")
	w.SQL(t, "update space_imports set updated_at = now() - interval '7 hours' where id = $1", id)
	cleanup()
	cleanup()
	if n := w.Count(t, "select count(*) from river.river_job where kind = 'import_step' and state <> 'completed'"); n != 1 {
		t.Errorf("%d jobs go on with the import", n)
	}
	// And one that is not through after seven days never will be.
	w.SQL(t, "update space_imports set created_at = now() - interval '7 days' where id = $1", id)
	cleanup()
	w.steps(t, worker, nil)
	if current := w.get(t, id); current.Status != openapi.SpaceImportFailed || *current.Failure != openapi.SpaceImportExpired || stored() != 0 {
		t.Errorf("after seven days the import is %+v", current)
	}
	if n := w.Count(t, "select count(*) from conversations where kind = 'public'"); n != 1 {
		t.Errorf("%d channels are left", n)
	}
}

// Nothing is written into a space that is not in use: the import ends, and what it had written goes.
func TestAnImportEndsWithItsSpace(t *testing.T) {
	t.Parallel()
	for state, change := range map[string]string{
		"deleted":   "update spaces set deleted_at = now(), purge_at = now() + interval '30 days'",
		"suspended": "update spaces set suspended_at = now(), suspension_reason = 'reported'",
	} {
		t.Run(state, func(t *testing.T) { importEndsWithItsSpace(t, change) })
	}
}

func importEndsWithItsSpace(t *testing.T, change string) {
	t.Parallel()
	w := newWorkspace(t)
	short := imports.NewStepWorker(w.Imports, nil).WithBatches(3, 0)
	id := w.ready(t, short, slacktest.Pack(t, slacktest.Files(t)))
	w.choose(t, id)
	w.steps(t, short, func(n int) {
		if n != 2 {
			return
		}
		w.SQL(t, change)
	})
	w.SQL(t, "update spaces set deleted_at = null, purge_at = null, suspended_at = null, suspension_reason = null")
	if ended := w.get(t, id); ended.Status != openapi.SpaceImportCancelled {
		t.Errorf("the import is %s", ended.Status)
	}
	if n := w.Count(t, "select count(*) from messages") + w.Count(t, "select count(*) from conversations where kind = 'public'"); n != 1 {
		t.Errorf("%d messages and channels are left", n)
	}
}
