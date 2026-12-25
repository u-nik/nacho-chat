//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// keywords is the trigger of a workflow that starts on a message with one of the words.
func keywords(includeReplies bool, words ...string) object {
	return object{"kind": "message_posted", "keywords": words, "includeReplies": includeReplies}
}

// workflowsDone waits until the jobs that start workflows and execute their runs are done, so that what has not
// started by then does not start.
func (a *app) workflowsDone(t *testing.T) {
	t.Helper()
	eventually(t, "the workflows to settle", func() bool {
		return a.count(t, `select count(*) from river.river_job
			where kind in ('conversation_event', 'workflow_run') and state not in ('completed', 'discarded', 'cancelled')`) == 0
	})
}

// runsOf counts the runs of a workflow.
func (a *app) runsOf(t *testing.T, workflow uuid.UUID) int {
	t.Helper()
	return a.count(t, "select count(*) from workflow_runs where workflow_id = $1", workflow)
}

// byBot returns the messages of a conversation the bot wrote, oldest first.
func (a *app) byBot(t *testing.T, who *person, space openapi.Space, conversation, bot uuid.UUID) []openapi.Message {
	t.Helper()
	var found []openapi.Message
	for _, message := range a.history(t, who, space, conversation, "?limit=100") {
		if message.Author.Id == bot {
			found = append(found, message)
		}
	}
	return found
}

// A message with a keyword gets its answer in the thread, with who wrote it, its text and its link; a message
// without one, in a channel the workflow is not switched on in, an edit, a reply without the option, and what a
// bot writes start nothing. The answer, which repeats the keyword, does not start the workflow again
// (docs/specification.md 3.25).
func TestAMessageWithAKeywordGetsItsAnswerInTheThread(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	support := a.channel(t, ada, acme, "support", nil)
	other := a.channel(t, ada, acme, "other", nil)
	a.joinChannel(t, mia, acme, support.Id, member.Id)
	a.joinChannel(t, mia, acme, other.Id, member.Id)

	runbook := a.running(t, ada, acme, support.Id, "Runbook", object{
		"emoji": "📕", "trigger": keywords(false, "outage", "Störung"),
		"steps": []object{sendStep("{{trigger.member}}, see the runbook. {{trigger.message.link}} said: {{trigger.message.text}}", object{"kind": "thread"})},
	})
	listed := a.channelWorkflows(t, mia, acme, support.Id)
	if len(listed) != 1 || listed[0].Startable {
		t.Fatalf("workflows of the channel = %+v, want the one that does not start by hand", listed)
	}
	posted, err := listed[0].Trigger.AsWorkflowTriggerMessagePosted()
	if err != nil || posted.Kind != openapi.MessagePosted || !slices.Equal(posted.Keywords, []string{"outage", "Störung"}) || posted.IncludeReplies {
		t.Errorf("every member sees what starts it: %+v, %v", posted, err)
	}

	said := a.say(t, mia, acme, support.Id, "We have an OUTAGE in eu-1")
	a.workflowsDone(t)
	answers := a.replies(t, mia, acme, support.Id, said.Id, "")
	if len(answers) != 1 {
		t.Fatalf("the thread holds %d answers, want the one of the workflow", len(answers))
	}
	answer := answers[0]
	link := a.public.Message(acme.Slug, support.Id.String(), said.Id.String())
	want := "<@" + member.Id.String() + ">, see the runbook. " + link + " said: We have an OUTAGE in eu-1"
	if answer.Author.Id != runbook.Bot.Id || answer.Body != want || answer.Label == nil || *answer.Label.Name != "Runbook" {
		t.Errorf("answer = %+v, want %q by the bot", answer, want)
	}
	runs := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, runbook.Id, "/runs"), nil), http.StatusOK)
	if len(runs.Items) != 1 || runs.Items[0].State != "succeeded" || runs.Items[0].StartedBy != nil || runs.CappedCount == nil || *runs.CappedCount != 0 {
		t.Fatalf("history = %+v, want one run nobody started", runs)
	}

	// None of this starts it again: the answer itself repeats the keyword.
	a.say(t, mia, acme, other.Id, "outage over there")
	plain := a.say(t, mia, acme, support.Id, "all quiet")
	a.edit(t, mia, acme, support.Id, plain.Id, "all quiet, no outage")
	a.reply(t, mia, acme, support.Id, said.Id, "the outage goes on")
	bot := a.bot(t, ada, acme, "Pager")
	a.addTo(t, ada, acme, support.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:write")
	if got := a.botSays(t, token.Secret, acme, support.Id, "outage reported by the pager"); got.status != http.StatusCreated {
		t.Fatalf("the bot writes: status %d, body %q", got.status, got.body)
	}
	hook := a.webhook(t, ada, acme, support.Id, object{"bot": object{"name": "Alerts"}})
	a.postHook(t, hook.Url, "outage detected")
	a.workflowsDone(t)
	if n := a.runsOf(t, runbook.Id); n != 1 {
		t.Errorf("%d runs after messages that start nothing, want 1", n)
	}

	// A reply that was also sent to the channel is a message there.
	a.replyToo(t, mia, acme, support.Id, said.Id, "outage over")
	a.workflowsDone(t)
	if n := a.runsOf(t, runbook.Id); n != 2 {
		t.Fatalf("%d runs after a reply that was also sent to the channel, want 2", n)
	}

	// With the option, a reply counts, and its answer goes into the same thread.
	runbook = a.save(t, ada, acme, a.getWorkflow(t, ada, acme, runbook.Id), object{"trigger": keywords(true, "outage")})
	a.reply(t, mia, acme, support.Id, said.Id, "outage, part two")
	a.workflowsDone(t)
	if n := a.runsOf(t, runbook.Id); n != 3 {
		t.Fatalf("%d runs after a reply with the option, want 3", n)
	}
	thread := a.replies(t, mia, acme, support.Id, said.Id, "")
	if last := thread[len(thread)-1]; last.Author.Id != runbook.Bot.Id || !strings.HasSuffix(last.Body, "said: outage, part two") {
		t.Errorf("the last answer of the thread = %+v", last)
	}

	// A scheduled message counts when it is sent, and so does /me.
	a.schedule(t, mia, acme, support.Id, object{"body": "scheduled outage notice"})
	a.due(t)
	if got := a.run(t, mia, acme, support.Id, "/me reports an outage"); got.status != http.StatusOK && got.status != http.StatusCreated {
		t.Fatalf("/me: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the scheduled message", func() bool { return a.runsOf(t, runbook.Id) == 5 })
	a.workflowsDone(t)
	if n := a.runsOf(t, runbook.Id); n != 5 {
		t.Errorf("%d runs after a scheduled message and /me, want 5", n)
	}
}

// A reaction with the emoji starts its workflow in every skin tone, on any message of the channel and its threads,
// once per person, message and emoji; another emoji and a bot's reaction start nothing.
func TestAReactionStartsItsWorkflowOncePerPersonMessageAndEmoji(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	tickets := a.channel(t, ada, acme, "tickets", nil)
	elsewhere := a.channel(t, ada, acme, "elsewhere", nil)

	flag := a.running(t, ada, acme, general.Id, "Flag", object{
		"trigger": object{"kind": "reaction_added", "emoji": "👍"},
		"steps": []object{sendStep("{{trigger.member}} flagged {{trigger.message.author}} with {{trigger.emoji}}: {{trigger.message.text}} ({{trigger.message.link}})",
			object{"kind": "channel", "conversationId": tickets.Id})},
	})
	said := a.say(t, bob, acme, general.Id, "The printer is on fire")
	react := func(who *person, message uuid.UUID, emoji string, method string) {
		t.Helper()
		got := a.call(t, who, method, reactionPath(acme, general.Id, message, emoji), nil)
		if got.status >= 300 {
			t.Fatalf("%s %s %s: status %d, body %q", who.name, method, emoji, got.status, got.body)
		}
	}
	react(mia, said.Id, "👍🏽", http.MethodPut)
	a.workflowsDone(t)
	flagged := a.byBot(t, ada, acme, tickets.Id, flag.Bot.Id)
	link := a.public.Message(acme.Slug, general.Id.String(), said.Id.String())
	want := "<@" + miaMember.Id.String() + "> flagged <@" + bobMember.Id.String() + "> with 👍🏽: The printer is on fire (" + link + ")"
	if len(flagged) != 1 || flagged[0].Body != want {
		t.Fatalf("tickets hold %+v, want %q", flagged, want)
	}

	// Taken back and given again, in another tone: the same person, message and emoji start nothing.
	react(mia, said.Id, "👍🏽", http.MethodDelete)
	react(mia, said.Id, "👍", http.MethodPut)
	react(mia, said.Id, "👎", http.MethodPut)
	bot := a.bot(t, ada, acme, "Voter")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "reactions:write")
	if got := a.asBot(t, token.Secret, http.MethodPut, reactionPath(acme, general.Id, said.Id, "👍"), nil); got.status >= 300 {
		t.Fatalf("the bot reacts: status %d, body %q", got.status, got.body)
	}
	there := a.say(t, ada, acme, elsewhere.Id, "not watched")
	if got := a.call(t, ada, http.MethodPut, reactionPath(acme, elsewhere.Id, there.Id, "👍"), nil); got.status >= 300 {
		t.Fatalf("a reaction elsewhere: status %d", got.status)
	}
	a.workflowsDone(t)
	if n := a.runsOf(t, flag.Id); n != 1 {
		t.Errorf("%d runs, want the first one only", n)
	}

	// Somebody else, and a reply of the thread, count.
	react(bob, said.Id, "👍🏿", http.MethodPut)
	answer := a.reply(t, mia, acme, general.Id, said.Id, "Call the fire brigade")
	react(ada, answer.Id, "👍", http.MethodPut)
	a.workflowsDone(t)
	if n := a.runsOf(t, flag.Id); n != 3 {
		t.Errorf("%d runs after another person and a reply, want 3", n)
	}
}

// Whoever joins a channel is welcomed, every way in: on their own, added, with a user group, as a guest of the
// channel, into a default channel and the main channel when they join the space, and with everybody when the
// channel takes in the members of the space. Joining again counts again; a bot joining counts for nothing.
func TestWhoeverJoinsIsWelcomedEveryWayIn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	onboarding := a.channel(t, ada, acme, "onboarding", nil)
	lobby := a.channel(t, ada, acme, "lobby", nil)
	welcome := func(channel uuid.UUID, name string) openapi.Workflow {
		return a.running(t, ada, acme, channel, name, object{
			"trigger": object{"kind": "member_joined"}, "steps": []object{sendStep("Welcome {{trigger.member}} to {{trigger.channel}}!", nil)},
		})
	}
	inOnboarding, inGeneral, inLobby := welcome(onboarding.Id, "Onboarding"), welcome(general.Id, "Greeter"), welcome(lobby.Id, "Lobby")
	// welcomed counts whom a workflow welcomed in a channel, and how often.
	welcomed := func(workflow openapi.Workflow, channel uuid.UUID) map[uuid.UUID]int {
		t.Helper()
		a.workflowsDone(t)
		counts := map[uuid.UUID]int{}
		for _, message := range a.byBot(t, ada, acme, channel, workflow.Bot.Id) {
			if len(message.Mentions) != 1 || !strings.HasPrefix(message.Body, "Welcome <@") {
				t.Fatalf("welcome %q mentions %+v", message.Body, message.Mentions)
			}
			counts[message.Mentions[0].Id]++
		}
		return counts
	}
	expect := func(what string, got map[uuid.UUID]int, want map[uuid.UUID]int) {
		t.Helper()
		if len(got) != len(want) {
			t.Errorf("%s: welcomed %v, want %v", what, got, want)
			return
		}
		for member, n := range want {
			if got[member] != n {
				t.Errorf("%s: welcomed %v, want %v", what, got, want)
				return
			}
		}
	}

	// On their own, and added by somebody.
	bob, cy := a.person(t, "bob"), a.person(t, "cy")
	bobMember, cyMember := a.join(t, ada, acme, bob, "member"), a.join(t, ada, acme, cy, "member")
	a.joinChannel(t, bob, acme, onboarding.Id, bobMember.Id)
	a.addTo(t, ada, acme, onboarding.Id, cyMember.Id)
	expect("on their own and added", welcomed(inOnboarding, onboarding.Id), map[uuid.UUID]int{bobMember.Id: 1, cyMember.Id: 1})

	// With a user group, one job for everybody it brings; who is in already is not welcomed again.
	dan, eve := a.person(t, "dan"), a.person(t, "eve")
	danMember, eveMember := a.join(t, ada, acme, dan, "member"), a.join(t, ada, acme, eve, "member")
	devs := a.group(t, ada, acme, "devs", nil)
	a.addToGroup(t, ada, acme, devs.Id, danMember.Id, eveMember.Id, bobMember.Id)
	a.workflowsDone(t)
	before := a.count(t, "select count(*) from river.river_job where kind = 'conversation_event'")
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, onboarding.Id, "/members"), object{"groupId": devs.Id}); got.status >= 300 {
		t.Fatalf("add the group: status %d, body %q", got.status, got.body)
	}
	expect("with a group", welcomed(inOnboarding, onboarding.Id), map[uuid.UUID]int{bobMember.Id: 1, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1})
	if n := a.count(t, "select count(*) from river.river_job where kind = 'conversation_event'") - before; n != 1 {
		t.Errorf("a group brought two people with %d jobs, want 1", n)
	}

	// Joining the space: into a default channel, and into the main channel.
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, onboarding.Id), object{"default": true}); got.status != http.StatusOK {
		t.Fatalf("make onboarding a default channel: status %d, body %q", got.status, got.body)
	}
	fay := a.person(t, "fay")
	fayMember := a.join(t, ada, acme, fay, "member")
	expect("into the default channel", welcomed(inOnboarding, onboarding.Id),
		map[uuid.UUID]int{bobMember.Id: 1, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1, fayMember.Id: 1})
	everybody := map[uuid.UUID]int{bobMember.Id: 1, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1, fayMember.Id: 1}
	expect("into the main channel", welcomed(inGeneral, general.Id), everybody)

	// A guest, into the channels of the invitation.
	gus := a.person(t, "gus")
	gusMember := a.guest(t, ada, acme, gus, lobby.Id)
	expect("as a guest", welcomed(inLobby, lobby.Id), map[uuid.UUID]int{gusMember.Id: 1})

	// Everybody at once, when the lobby takes in the members of the space; ada, who created it, is in already.
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, lobby.Id), object{"default": true, "addExistingMembers": true}); got.status != http.StatusOK {
		t.Fatalf("take everybody into the lobby: status %d, body %q", got.status, got.body)
	}
	expect("with everybody", welcomed(inLobby, lobby.Id),
		map[uuid.UUID]int{gusMember.Id: 1, bobMember.Id: 1, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1, fayMember.Id: 1})

	// Again after leaving; a bot joining counts for nothing.
	if left := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, onboarding.Id, bobMember.Id), nil); left.status != http.StatusNoContent {
		t.Fatalf("bob leaves: status %d, body %q", left.status, left.body)
	}
	a.joinChannel(t, bob, acme, onboarding.Id, bobMember.Id)
	bot := a.bot(t, ada, acme, "Helper")
	a.addTo(t, ada, acme, onboarding.Id, bot.Id)
	expect("again, and a bot", welcomed(inOnboarding, onboarding.Id),
		map[uuid.UUID]int{bobMember.Id: 2, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1, fayMember.Id: 1})

	// A guest who becomes a member joins the main channel and the default channels, as if joining the space; the
	// lobby, where gus is already, does not welcome him again.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, gusMember.Id), object{"role": "member"}); got.status != http.StatusOK {
		t.Fatalf("gus becomes a member: status %d, body %q", got.status, got.body)
	}
	everybody[gusMember.Id] = 1
	expect("a guest who became a member, in the main channel", welcomed(inGeneral, general.Id), everybody)
	expect("a guest who became a member, in a default channel", welcomed(inOnboarding, onboarding.Id),
		map[uuid.UUID]int{bobMember.Id: 2, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1, fayMember.Id: 1, gusMember.Id: 1})
	expect("a guest who became a member, where he was", welcomed(inLobby, lobby.Id),
		map[uuid.UUID]int{gusMember.Id: 1, bobMember.Id: 1, cyMember.Id: 1, danMember.Id: 1, eveMember.Id: 1, fayMember.Id: 1})
}

// The job that comes again for the same change starts nothing twice: a run carries the key of what started it.
func TestTheJobTwiceForTheSameChangeStartsOneRun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	team := a.channel(t, ada, acme, "team", nil)
	answer := a.running(t, ada, acme, general.Id, "Answer", object{"trigger": keywords(false, "help")})
	greet := a.running(t, ada, acme, team.Id, "Greet", object{"trigger": object{"kind": "member_joined"}})

	a.say(t, mia, acme, general.Id, "help me")
	a.joinChannel(t, mia, acme, team.Id, member.Id)
	a.workflowsDone(t)
	if a.runsOf(t, answer.Id) != 1 || a.runsOf(t, greet.Id) != 1 {
		t.Fatalf("runs %d and %d, want one each", a.runsOf(t, answer.Id), a.runsOf(t, greet.Id))
	}
	inserter, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := a.Owner(t).Query(context.Background(), "select args from river.river_job where kind = 'conversation_event' order by id")
	if err != nil {
		t.Fatal(err)
	}
	var again []river.InsertManyParams
	for rows.Next() {
		var raw []byte
		var args workflows.EventArgs
		if err := rows.Scan(&raw); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &args); err != nil {
			t.Fatal(err)
		}
		again = append(again, river.InsertManyParams{Args: args})
	}
	if err := rows.Err(); err != nil || len(again) < 2 {
		t.Fatalf("jobs of the changes: %d, %v", len(again), err)
	}
	if _, err := inserter.InsertMany(context.Background(), again); err != nil {
		t.Fatal(err)
	}
	a.workflowsDone(t)
	if a.runsOf(t, answer.Id) != 1 || a.runsOf(t, greet.Id) != 1 {
		t.Errorf("after the jobs came again: runs %d and %d, want one each", a.runsOf(t, answer.Id), a.runsOf(t, greet.Id))
	}
}

// A run keeps the message of its trigger, never its text: a message deleted before the job starts nothing, and one
// deleted before a step reads it leaves the text empty and its thread gone. An edit that adds the keyword before the
// job runs starts nothing either: the keywords are compared when the message is sent.
func TestAMessageDeletedInTheMeantimeStartsNothingAndLosesItsText(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	quote := a.running(t, ada, acme, general.Id, "Quote", object{
		"trigger": keywords(false, "outage"),
		"steps":   []object{sendStep("Quoted: [{{trigger.message.text}}]", nil), sendStep("In the thread", object{"kind": "thread"})},
	})

	// Without the worker, the job waits; the message goes before it runs. Another message gets the keyword by an edit.
	said := a.say(t, mia, acme, general.Id, "outage, sorry, wrong channel")
	if got := a.call(t, mia, http.MethodDelete, messagePath(acme, general.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	quiet := a.say(t, mia, acme, general.Id, "all quiet")
	a.edit(t, mia, acme, general.Id, quiet.Id, "all quiet? no, an outage")
	if n := a.count(t, "select count(*) from river.river_job where kind = 'conversation_event'"); n != 1 {
		t.Errorf("%d jobs to start workflows, want the one for the message with the keyword", n)
	}
	a.startWorker(t)
	a.workflowsDone(t)
	if n := a.runsOf(t, quote.Id); n != 0 {
		t.Fatalf("%d runs for a deleted message, want none", n)
	}

	// A run whose message goes after it started, as the trigger would have stored it.
	gone := a.say(t, mia, acme, general.Id, "for the record")
	if got := a.call(t, mia, http.MethodDelete, messagePath(acme, general.Id, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	stored := a.getWorkflow(t, ada, acme, quote.Id)
	steps, err := json.Marshal(stored.Steps)
	if err != nil {
		t.Fatal(err)
	}
	trigger, err := json.Marshal(stored.Trigger)
	if err != nil {
		t.Fatal(err)
	}
	message := gone.Id.String()
	variables, err := json.Marshal(map[string]map[string]string{
		"trigger.member":       {"type": "member", "value": member.Id.String()},
		"trigger.channel":      {"type": "channel", "value": general.Id.String()},
		"trigger.time":         {"type": "time", "value": time.Now().UTC().Format(time.RFC3339Nano)},
		"workflow.name":        {"type": "text", "value": "Quote"},
		"trigger.message":      {"type": "message", "value": message},
		"trigger.message.text": {"type": "message_text", "value": message},
		"trigger.message.link": {"type": "message_link", "value": message},
	})
	if err != nil {
		t.Fatal(err)
	}
	runID := uuid.Must(uuid.NewV7())
	a.sql(t, `insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps, position, variables, trigger_key)
		values ($1, $2, $3, 1, $4, $5, $6, $7, $8, gen_random_uuid())`, acme.Id, runID, quote.Id, general.Id, trigger, steps, stepID(t, stored.Steps[0]), variables)
	inserter, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	queued, err := inserter.Insert(context.Background(), workflows.RunArgs{SpaceID: acme.Id, RunID: runID}, &river.InsertOpts{ScheduledAt: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	a.sql(t, "update workflow_runs set job_id = $1 where id = $2", queued.Job.ID, runID)
	a.sql(t, "update river.river_job set scheduled_at = now(), state = 'available' where id = $1", queued.Job.ID)
	detail := a.ended(t, ada, acme, openapi.WorkflowRun{Id: runID, WorkflowId: quote.Id})
	if detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureThreadGone || len(detail.Steps) != 2 {
		t.Errorf("run = %+v, want the second step to fail with thread_gone", detail)
	}
	sent := a.byBot(t, ada, acme, general.Id, quote.Bot.Id)
	if len(sent) != 1 || sent[0].Body != "Quoted: []" {
		t.Errorf("the bot sent %+v, want the deleted message quoted as nothing", sent)
	}
}

// The text of a message is a text value: whatever it addresses, the answer that quotes it reaches nobody.
func TestTheTextOfATriggeringMessageMentionsNobody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	echo := a.running(t, ada, acme, general.Id, "Echo", object{
		"trigger": keywords(false, "outage"), "steps": []object{sendStep("Heads-up: {{trigger.message.text}}", nil)},
	})
	a.say(t, mia, acme, general.Id, "outage <@channel> and <@"+bobMember.Id.String()+">")
	a.workflowsDone(t)
	sent := a.byBot(t, ada, acme, general.Id, echo.Bot.Id)
	if len(sent) != 1 {
		t.Fatalf("the bot sent %d messages, want 1", len(sent))
	}
	if want := `Heads-up: outage <\@channel> and <\@` + bobMember.Id.String() + ">"; sent[0].Body != want || len(sent[0].Mentions) != 0 {
		t.Errorf("answer = %q with mentions %+v, want %q mentioning nobody", sent[0].Body, sent[0].Mentions, want)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1", sent[0].Id); n != 0 {
		t.Errorf("the answer counts %d mentions", n)
	}
}

// Beyond the caps of unfinished runs, a trigger starts nothing and the history says how often that happened.
func TestTheCapsKeepATriggerFromStartingRuns(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	busy := a.running(t, ada, acme, general.Id, "Busy", object{"trigger": keywords(false, "go")})
	a.plant(t, acme, busy.Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow)
	a.say(t, ada, acme, general.Id, "go")
	a.say(t, ada, acme, general.Id, "go on")
	a.workflowsDone(t)
	if n := a.runsOf(t, busy.Id); n != workflows.MaxUnfinishedRunsPerWorkflow {
		t.Errorf("%d runs beyond the cap, want %d", n, workflows.MaxUnfinishedRunsPerWorkflow)
	}
	runs := into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, busy.Id, "/runs?limit=1"), nil), http.StatusOK)
	if runs.CappedCount == nil || *runs.CappedCount != 2 {
		t.Errorf("history says %v runs were kept from starting, want 2", runs.CappedCount)
	}
	// Once they end, it starts again; what was kept from starting stays told for a day, not longer.
	a.sql(t, "update workflow_runs set ended_at = now(), state = 'cancelled' where workflow_id = $1", busy.Id)
	a.say(t, ada, acme, general.Id, "go again")
	a.workflowsDone(t)
	if n := a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and ended_at is not null and state = 'succeeded'", busy.Id); n != 1 {
		t.Errorf("%d runs after the cap, want 1", n)
	}
	a.sql(t, "update workflow_capped_starts set hour = hour - interval '1 day' where workflow_id = $1", busy.Id)
	runs = into[openapi.WorkflowRunList](t, a.call(t, ada, http.MethodGet, workflowPath(acme, busy.Id, "/runs?limit=1"), nil), http.StatusOK)
	if runs.CappedCount == nil || *runs.CappedCount != 0 {
		t.Errorf("a day later the history says %v, want 0", runs.CappedCount)
	}
}

// What happens in one space never starts a workflow of another, and a workflow starts only in the channels it is
// switched on in, while it is published.
func TestATriggerStartsOnlyWhereTheWorkflowRuns(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	acmeGeneral, globexGeneral := a.mainChannel(t, ada, acme), a.mainChannel(t, ada, globex)
	theirs := a.running(t, ada, globex, globexGeneral.Id, "Theirs", object{"trigger": keywords(false, "deploy")})
	draft := a.workflow(t, ada, acme, "Draft", object{"trigger": keywords(false, "deploy")})
	a.activate(t, ada, acme, draft.Id, acmeGeneral.Id)

	a.say(t, ada, acme, acmeGeneral.Id, "deploy now")
	a.workflowsDone(t)
	if a.runsOf(t, theirs.Id) != 0 || a.runsOf(t, draft.Id) != 0 {
		t.Errorf("runs in the other space %d, of the draft %d, want none", a.runsOf(t, theirs.Id), a.runsOf(t, draft.Id))
	}
	a.say(t, ada, globex, globexGeneral.Id, "deploy now")
	a.workflowsDone(t)
	if a.runsOf(t, theirs.Id) != 1 {
		t.Errorf("runs in its own space %d, want 1", a.runsOf(t, theirs.Id))
	}
	// Unpublished, it starts nothing in its own space either.
	if got := a.call(t, ada, http.MethodDelete, workflowPath(globex, theirs.Id, "/publication"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unpublish: status %d, body %q", got.status, got.body)
	}
	a.say(t, ada, globex, globexGeneral.Id, "deploy again")
	a.workflowsDone(t)
	if a.runsOf(t, theirs.Id) != 1 {
		t.Errorf("runs of the unpublished workflow %d, want still 1", a.runsOf(t, theirs.Id))
	}

	// Published again, but its bot is out of the channel: what is said then starts nothing, also once the bot is back
	// before the job would run.
	a.publish(t, ada, globex, theirs.Id)
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(globex, globexGeneral.Id, theirs.Bot.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the bot out: status %d, body %q", got.status, got.body)
	}
	before := a.count(t, "select count(*) from river.river_job where kind = 'conversation_event'")
	a.say(t, ada, globex, globexGeneral.Id, "deploy while the bot is out")
	if n := a.count(t, "select count(*) from river.river_job where kind = 'conversation_event'") - before; n != 0 {
		t.Errorf("%d jobs queued while the bot was out of the channel", n)
	}
	a.addTo(t, ada, globex, globexGeneral.Id, theirs.Bot.Id)
	a.workflowsDone(t)
	if a.runsOf(t, theirs.Id) != 1 {
		t.Errorf("runs after the bot came back %d, want still 1", a.runsOf(t, theirs.Id))
	}
}

// An attempt that finds the quoted message gone, after one before it sent the step's message, goes on with what was
// sent instead of failing the step: past a message, or waiting for the buttons it carries. A step that never sent
// fails as invalid.
func TestARetryFindsWhatAnAttemptBeforeSent(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	quote := a.running(t, ada, acme, general.Id, "Quote", object{
		"trigger": keywords(false, "never"),
		"steps":   []object{sendStep("{{trigger.message.text}}", nil), sendStep("Next step", nil)},
	})
	ask := a.running(t, ada, acme, general.Id, "Ask", object{
		"trigger": keywords(false, "never"),
		"steps":   []object{askStep("choice", "{{trigger.message.text}}", nil, []string{"Yes"}, nil), sendStep("Chosen: {{steps.choice.button}}", nil)},
	})
	inserter, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	// plant stores a run of the workflow at its first step about a message that is deleted by now, and lets its job
	// go; send, if there is one, is what the attempt before sent under the client ID of the run and the step.
	plant := func(flow openapi.Workflow, send func(clientID uuid.UUID, body string)) openapi.WorkflowRun {
		t.Helper()
		stored := a.getWorkflow(t, ada, acme, flow.Id)
		steps, err := json.Marshal(stored.Steps)
		if err != nil {
			t.Fatal(err)
		}
		trigger, err := json.Marshal(stored.Trigger)
		if err != nil {
			t.Fatal(err)
		}
		first := uuid.MustParse(stepID(t, stored.Steps[0]))
		gone := a.say(t, mia, acme, general.Id, "a message that goes")
		runID := uuid.Must(uuid.NewV7())
		if send != nil {
			send(uuid.NewSHA1(runID, first[:]), gone.Body)
		}
		if got := a.call(t, mia, http.MethodDelete, messagePath(acme, general.Id, gone.Id), nil); got.status != http.StatusNoContent {
			t.Fatalf("delete: status %d, body %q", got.status, got.body)
		}
		message := gone.Id.String()
		variables, err := json.Marshal(map[string]map[string]string{
			"trigger.member":       {"type": "member", "value": member.Id.String()},
			"trigger.channel":      {"type": "channel", "value": general.Id.String()},
			"trigger.time":         {"type": "time", "value": time.Now().UTC().Format(time.RFC3339Nano)},
			"workflow.name":        {"type": "text", "value": flow.Name},
			"trigger.message":      {"type": "message", "value": message},
			"trigger.message.text": {"type": "message_text", "value": message},
			"trigger.message.link": {"type": "message_link", "value": message},
		})
		if err != nil {
			t.Fatal(err)
		}
		a.sql(t, `insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps, position, variables, trigger_key)
			values ($1, $2, $3, 1, $4, $5, $6, $7, $8, gen_random_uuid())`, acme.Id, runID, flow.Id, general.Id, trigger, steps, first, variables)
		queued, err := inserter.Insert(context.Background(), workflows.RunArgs{SpaceID: acme.Id, RunID: runID}, &river.InsertOpts{ScheduledAt: time.Now().Add(time.Hour)})
		if err != nil {
			t.Fatal(err)
		}
		a.sql(t, "update workflow_runs set job_id = $1 where id = $2", queued.Job.ID, runID)
		a.sql(t, "update river.river_job set scheduled_at = now(), state = 'available' where id = $1", queued.Job.ID)
		return openapi.WorkflowRun{Id: runID, WorkflowId: flow.Id}
	}
	token := a.token(t, ada, acme, quote.Bot.Id, "messages:write")
	sent := plant(quote, func(clientID uuid.UUID, body string) {
		got := a.asBot(t, token.Secret, http.MethodPost, conversationPath(acme, general.Id, "/messages"), object{"clientId": clientID.String(), "body": body})
		if got.status != http.StatusCreated {
			t.Fatalf("the bot sends: status %d, body %q", got.status, got.body)
		}
	})
	if detail := a.ended(t, ada, acme, sent); detail.State != "succeeded" || len(detail.Steps) != 2 || detail.Steps[0].Outcome != "succeeded" {
		t.Errorf("run after a send of the attempt before = %+v, want it to go on and succeed", detail)
	}
	if detail := a.ended(t, ada, acme, plant(quote, nil)); detail.State != "failed" || detail.Failure == nil || *detail.Failure != openapi.WorkflowRunFailureInvalid {
		t.Errorf("run without a send before = %+v, want it to fail as invalid", detail)
	}

	// The buttons the attempt before sent: the run waits for them and goes on with the choice.
	asked := plant(ask, func(clientID uuid.UUID, body string) {
		_, created, err := a.chat(t).Send(t.Context(), tenant.Bot(ask.Bot.Id), acme.Id, general.Id, chat.Post{
			ClientID: clientID, Body: body,
			Actions: &chat.Actions{Buttons: []chat.Button{{Label: "Yes", Style: openapi.ButtonPrimary}}, Hours: chat.ButtonsDefaultHours},
		})
		if err != nil || !created {
			t.Fatalf("the bot sends buttons: created %v, %v", created, err)
		}
	})
	a.waiting(t, ada, acme, asked)
	into[openapi.Message](t, a.choose(t, mia, acme, a.asked(t, mia, acme, general.Id), "Yes"), http.StatusCreated)
	if detail := a.ended(t, ada, acme, asked); detail.State != "succeeded" || len(detail.Steps) != 2 {
		t.Errorf("run after the buttons of the attempt before = %+v, want it to go on with the choice", detail)
	}
	if last := a.last(t, ada, acme, general.Id); last.Body != "Chosen: Yes" {
		t.Errorf("last message %q, want the step after the choice", last.Body)
	}
}

// A step with buttons in a run a trigger started asks in the thread of the message: the author of the message and
// whoever reacted choose, each where the step names them, and the run goes on with both. The author of a bot's
// message chooses nothing, so that step fails as invalid instead of waiting for nobody (docs/specification.md 3.25).
func TestButtonsOfATriggeredRunAskInTheThreadWhomTheTriggerNames(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	thread := object{"kind": "thread"}
	approve := a.running(t, ada, acme, general.Id, "Approve", object{
		"trigger": object{"kind": "reaction_added", "emoji": "✅"},
		"steps": []object{
			askStep("author", "{{trigger.member}} asks you to confirm", thread, []string{"Confirm"},
				object{"choosers": object{"kind": "members", "variables": []string{"trigger.message.author"}}}),
			askStep("reactor", "And you?", thread, []string{"Sure"}, object{"choosers": object{"kind": "starter"}}),
			sendStep("{{steps.author.member}} and {{steps.reactor.member}} confirmed", thread),
		},
	})
	said := a.say(t, bob, acme, general.Id, "Deploy on Friday?")
	if got := a.call(t, mia, http.MethodPut, reactionPath(acme, general.Id, said.Id, "✅"), nil); got.status >= 300 {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	// askedIn waits for the reply with buttons the run sent as its nth message in the thread.
	askedIn := func(n int) openapi.Message {
		t.Helper()
		var found openapi.Message
		eventually(t, "the buttons in the thread", func() bool {
			replies := a.byBotIn(t, bob, acme, general.Id, said.Id, approve.Bot.Id)
			if len(replies) < n || replies[n-1].Actions == nil {
				return false
			}
			found = replies[n-1]
			return true
		})
		return found
	}
	onlyChooser := func(message openapi.Message, want uuid.UUID) {
		t.Helper()
		members := message.Actions.Choosers.Members
		if message.Actions.Choosers.Everyone || len(members) != 1 || members[0].Id != want {
			t.Fatalf("%q may be chosen by %+v, want only %s", message.Body, message.Actions.Choosers, want)
		}
	}
	first := askedIn(1)
	onlyChooser(first, bobMember.Id)
	if got := a.choose(t, mia, acme, first, "Confirm"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("whoever reacted chooses for the author: status %d, body %q", got.status, got.body)
	}
	into[openapi.Message](t, a.choose(t, bob, acme, first, "Confirm"), http.StatusCreated)
	second := askedIn(2)
	onlyChooser(second, miaMember.Id)
	into[openapi.Message](t, a.choose(t, mia, acme, second, "Sure"), http.StatusCreated)
	// The choice reaches the run by a job of its own, which ends it.
	eventually(t, "the run to succeed", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'succeeded'", approve.Id) == 1
	})
	replies := a.byBotIn(t, bob, acme, general.Id, said.Id, approve.Bot.Id)
	want := "<@" + bobMember.Id.String() + "> and <@" + miaMember.Id.String() + "> confirmed"
	if len(replies) != 3 || replies[2].Body != want {
		t.Fatalf("the thread holds %+v, want the two questions and %q", replies, want)
	}

	// A reaction to the bot's own message: its author alone may not be the one to choose, but with whoever reacted the
	// buttons have somebody who can.
	either := a.running(t, ada, acme, general.Id, "Either", object{
		"trigger": object{"kind": "reaction_added", "emoji": "👀"},
		"steps": []object{askStep("look", "Who looks?", thread, []string{"Me"},
			object{"choosers": object{"kind": "members", "variables": []string{"trigger.message.author", "trigger.member"}}})},
	})
	token := a.token(t, ada, acme, approve.Bot.Id, "messages:write")
	posted := a.asBot(t, token.Secret, http.MethodPost, conversationPath(acme, general.Id, "/messages"), object{"clientId": uuid.NewString(), "body": "Release 1.2 is out"})
	botSaid := into[openapi.Message](t, posted, http.StatusCreated)
	if got := a.call(t, mia, http.MethodPut, reactionPath(acme, general.Id, botSaid.Id, "✅"), nil); got.status >= 300 {
		t.Fatalf("react to the bot: status %d, body %q", got.status, got.body)
	}
	a.workflowsDone(t)
	if n := a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'failed' and failure = 'invalid'", approve.Id); n != 1 {
		t.Errorf("%d runs failed as invalid, want the one about the bot's message", n)
	}
	if got := a.byBotIn(t, ada, acme, general.Id, botSaid.Id, approve.Bot.Id); len(got) != 0 {
		t.Errorf("the bot's message got replies %+v, want none", got)
	}
	if got := a.call(t, mia, http.MethodPut, reactionPath(acme, general.Id, botSaid.Id, "👀"), nil); got.status >= 300 {
		t.Fatalf("look at the bot's message: status %d, body %q", got.status, got.body)
	}
	var looked openapi.Message
	eventually(t, "the buttons of the other workflow", func() bool {
		replies := a.byBotIn(t, mia, acme, general.Id, botSaid.Id, either.Bot.Id)
		if len(replies) == 0 || replies[0].Actions == nil {
			return false
		}
		looked = replies[0]
		return true
	})
	// The message names only who can choose: the bot that wrote the message is no one to wait for.
	onlyChooser(looked, miaMember.Id)
	into[openapi.Message](t, a.choose(t, mia, acme, looked, "Me"), http.StatusCreated)
	eventually(t, "the other run to succeed", func() bool {
		return a.count(t, "select count(*) from workflow_runs where workflow_id = $1 and state = 'succeeded'", either.Id) == 1
	})
}

// A job that counted the runs a cap kept from starting is done with that count in the same transaction: worked again
// after it committed, as when its pod dies before the queue notes the job, it does not count them twice. The worker
// here fails each job right after it has done its work, and the queue tries it again at once.
func TestACappedStartIsCountedOnceAlsoWhenItsJobComesAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	busy := a.running(t, ada, acme, general.Id, "Busy", object{"trigger": keywords(false, "go")})
	a.plant(t, acme, busy.Id, general.Id, workflows.MaxUnfinishedRunsPerWorkflow)
	a.say(t, ada, acme, general.Id, "go")

	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	service := workflows.NewService(tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry())), jobs, a.chat(t), nil)
	dying := &diesAfterWork{inner: workflows.NewEventWorker(service)}
	workers := river.NewWorkers()
	river.AddWorker(workers, dying)
	client, err := river.NewClient(riverpgxv5.New(a.database.Pool), &river.Config{
		Schema:  db.JobSchema,
		Queues:  map[string]river.QueueConfig{workflows.QueueTriggers: {MaxWorkers: 1}},
		Workers: workers,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := client.Stop(ctx); err != nil {
			t.Errorf("stop the queue: %v", err)
		}
	})
	eventually(t, "the job to finish", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'conversation_event' and state in ('completed', 'discarded')") == 1
	})
	if n := a.count(t, "select count(*) from river.river_job where kind = 'conversation_event' and state = 'completed' and attempt = 1"); n != 1 {
		t.Errorf("%d jobs completed at their first attempt, want the one", n)
	}
	if n := dying.worked.Load(); n != 1 {
		t.Errorf("the job was worked %d times, want once", n)
	}
	if n := a.count(t, "select coalesce(sum(count), 0) from workflow_capped_starts where workflow_id = $1", busy.Id); n != 1 {
		t.Errorf("%d starts counted as capped, want 1", n)
	}
	if n := a.runsOf(t, busy.Id); n != workflows.MaxUnfinishedRunsPerWorkflow {
		t.Errorf("%d runs, want the cap", n)
	}
}

// diesAfterWork works a job of what happened in a channel and then fails it, as a pod that dies after the job's
// transaction committed and before the queue noted the job; a job that fails comes again at once.
type diesAfterWork struct {
	river.WorkerDefaults[workflows.EventArgs]
	inner  *workflows.EventWorker
	worked atomic.Int32
}

func (w *diesAfterWork) Work(ctx context.Context, job *river.Job[workflows.EventArgs]) error {
	w.worked.Add(1)
	if err := w.inner.Work(ctx, job); err != nil {
		return err
	}
	return errors.New("the pod died before the queue noted the job")
}

func (w *diesAfterWork) NextRetry(*river.Job[workflows.EventArgs]) time.Time {
	return time.Now()
}

// byBotIn returns the replies of a thread the bot wrote, oldest first.
func (a *app) byBotIn(t *testing.T, who *person, space openapi.Space, conversation, root, bot uuid.UUID) []openapi.Message {
	t.Helper()
	var found []openapi.Message
	for _, message := range a.replies(t, who, space, conversation, root, "") {
		if message.Author.Id == bot {
			found = append(found, message)
		}
	}
	return found
}

// {{trigger.emoji}} is the emoji as the message carries it when the run starts, also where the reaction was taken
// back and given again under another spelling before the job ran.
func TestTheEmojiOfARunIsTheSpellingTheMessageCarries(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	general := a.mainChannel(t, ada, acme)
	heart := a.running(t, ada, acme, general.Id, "Heart", object{
		"trigger": object{"kind": "reaction_added", "emoji": "\u2764"},
		"steps":   []object{sendStep("Got [{{trigger.emoji}}]", nil)},
	})
	said := a.say(t, ada, acme, general.Id, "love it")
	// Without the worker, both jobs wait: the reaction under one spelling, taken back, and given again under another.
	for _, step := range []struct{ method, emoji string }{
		{http.MethodPut, "\u2764\ufe0f"}, {http.MethodDelete, "\u2764\ufe0f"}, {http.MethodPut, "\u2764"},
	} {
		if got := a.call(t, mia, step.method, reactionPath(acme, general.Id, said.Id, step.emoji), nil); got.status >= 300 {
			t.Fatalf("%s %q: status %d, body %q", step.method, step.emoji, got.status, got.body)
		}
	}
	a.startWorker(t)
	a.workflowsDone(t)
	sent := a.byBot(t, ada, acme, general.Id, heart.Bot.Id)
	if len(sent) != 1 || sent[0].Body != "Got [\u2764]" {
		t.Errorf("the bot sent %+v, want one run with the spelling the message carries now", sent)
	}
}

// What the people of another space do in a shared channel starts no workflow here: their stand-ins never act, and
// what they do starts the workflows of their own space. A person of this space still does.
func TestTheStandInsOfASharedChannelStartNoWorkflow(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	deploy := a.running(t, s.ada, s.acme, s.launch.Id, "Deploy", object{"trigger": keywords(false, "deploy")})
	flag := a.running(t, s.ada, s.acme, s.launch.Id, "Flag", object{"trigger": object{"kind": "reaction_added", "emoji": "👍"}})
	greet := a.running(t, s.ada, s.acme, s.launch.Id, "Greet", object{"trigger": object{"kind": "member_joined"}})

	// A message of tim's, from globex, arrives in acme's channel as his stand-in's.
	a.say(t, s.tim, s.globex, s.copy.Id, "deploy from globex")
	a.copied(t, s.ada, s.acme, s.launch.Id, "the copy of tim's message", saying("deploy from globex"))
	// tim reacts to mia's message in globex's copy; the reaction arrives in acme as his stand-in's.
	ours := a.say(t, s.mia, s.acme, s.launch.Id, "ready when you are")
	theirs := a.copied(t, s.tim, s.globex, s.copy.Id, "the copy of mia's message", saying("ready when you are"))
	if got := a.call(t, s.tim, http.MethodPut, reactionPath(s.globex, s.copy.Id, theirs.Id, "👍"), nil); got.status >= 300 {
		t.Fatalf("tim reacts: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, "tim's reaction", func(message openapi.Message) bool {
		return message.Id == ours.Id && len(message.Reactions) == 1
	})
	// eve joins globex and its copy; her stand-in joins acme's channel.
	eve := a.person(t, "eve")
	eveMember := a.join(t, s.bob, s.globex, eve, "member")
	a.addTo(t, s.bob, s.globex, s.copy.Id, eveMember.Id)
	eventually(t, "eve's stand-in", func() bool {
		_, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, "Eve")
		return ok
	})
	a.workflowsDone(t)
	if a.runsOf(t, deploy.Id) != 0 || a.runsOf(t, flag.Id) != 0 || a.runsOf(t, greet.Id) != 0 {
		t.Errorf("stand-ins started runs: %d, %d, %d", a.runsOf(t, deploy.Id), a.runsOf(t, flag.Id), a.runsOf(t, greet.Id))
	}

	// mia, a person of acme, starts it.
	a.say(t, s.mia, s.acme, s.launch.Id, "deploy from acme")
	a.workflowsDone(t)
	if n := a.runsOf(t, deploy.Id); n != 1 {
		t.Errorf("%d runs after mia's message, want 1", n)
	}
}
