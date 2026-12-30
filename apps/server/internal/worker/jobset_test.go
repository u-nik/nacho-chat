package worker

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/imports"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// longJobs are the kinds that may take so long that their pod's death is noticed later than rescueAfter, each with its
// queue. Whoever adds one says with it that a crash may delay the job that long (docs/specification.md 5.9); otherwise
// the job works in batches or gets less time.
var longJobs = map[string]string{
	// Nobody waits for these.
	"command_response_cleanup": queue.Maintenance,
	"conversation_purge":       queue.Maintenance,
	"emoji_cleanup":            queue.Maintenance,
	"file_cleanup":             queue.Maintenance,
	"import_cleanup":           queue.Maintenance,
	"invitation_cleanup":       queue.Maintenance,
	"notification_cleanup":     queue.Maintenance,
	"platform_audit_cleanup":   queue.Maintenance,
	"reaction_keys":            queue.Maintenance,
	"search_sweep":             queue.Maintenance,
	"space_files_purge":        queue.Maintenance,
	"space_removal":            queue.Maintenance,
	"web_assets_cleanup":       queue.Maintenance,
	"workflow_run_cleanup":     queue.Maintenance,
	// Migration 00015 queues it, once, in the default queue.
	"left_channel_cleanup": river.QueueDefault,
	// These act for somebody, and take long only where there is much to do.
	"account_delete":         river.QueueDefault,
	"account_deletions_redo": river.QueueDefault,
	"file_scan":              chat.QueueScans,
	"guest_expiry":           river.QueueDefault,
	"import_step":            imports.Queue,
	"search_index":           river.QueueDefault,
	"shared_members":         river.QueueDefault,
	"shared_message":         river.QueueDefault,
	"workflow_run":           workflows.QueueRuns,
}

func jobsOfTheRole(t *testing.T) *jobSet {
	t.Helper()
	pusher, err := push.NewSender(push.Config{Subject: "https://app.nacho.example"})
	if err != nil {
		t.Fatal(err)
	}
	set, err := jobsOf(nil, Dependencies{Push: pusher})
	if err != nil {
		t.Fatal(err)
	}
	return set
}

// The queue takes a long job up again late (TestRiverLearnsTheTimeOfAJobWithTheMargin), so a job is one only on purpose,
// and none of those that send something to a person at once.
func TestEveryJobIsTakenUpAgainInTime(t *testing.T) {
	set := jobsOfTheRole(t)
	urgentQueues := []string{auth.QueueSignIn, chat.QueueCalls, chat.QueueDigests, push.Queue}
	urgentKinds := []string{"message_notify", "message_notify_named", "saved_message_reminder", "invitation_email"}
	for name, kind := range set.kinds {
		if _, ok := queues()[kind.queue]; !ok {
			t.Errorf("%s goes into the queue %q, which no pod works", name, kind.queue)
		}
		late := kind.rescuedAfter() > rescueAfter
		known, listed := longJobs[name]
		switch {
		case late && !listed:
			t.Errorf("%s may take %s: after a crash it stands for %s instead of %s; let it work in batches, or name it in longJobs",
				name, kind.timeout, kind.rescuedAfter(), rescueAfter)
		case !late && listed:
			t.Errorf("%s takes %s at most and is in longJobs all the same", name, kind.timeout)
		case listed && known != kind.queue:
			t.Errorf("%s is in the queue %q, longJobs says %q", name, kind.queue, known)
		}
		if late && (slices.Contains(urgentQueues, kind.queue) || slices.Contains(urgentKinds, name)) {
			t.Errorf("somebody waits for %s: after a crash it stands for %s", name, kind.rescuedAfter())
		}
	}
	for name := range longJobs {
		if _, ok := set.kinds[name]; !ok {
			t.Errorf("longJobs names %s, which is no job", name)
		}
	}
	for _, name := range urgentKinds {
		if _, ok := set.kinds[name]; !ok {
			t.Errorf("urgentKinds names %s, which is no job", name)
		}
	}
}

// River looks at the time a worker names: it must lie the margin above the one the job really has.
func TestRiverLearnsTheTimeOfAJobWithTheMargin(t *testing.T) {
	set := newJobSet()
	if err := add(set, &sessionCleanupWorker{}); err != nil {
		t.Fatal(err)
	}
	if got := set.kinds["session_cleanup"]; got.timeout != sessionCleanupTimeout || got.queue != queue.Maintenance {
		t.Errorf("session_cleanup = %+v", got)
	}
	timed := &timedWorker[SessionCleanupArgs]{Worker: &sessionCleanupWorker{}, timeout: sessionCleanupTimeout}
	if got := timed.Timeout(nil); got != sessionCleanupTimeout+rescueMargin {
		t.Errorf("River learns %s, want %s", got, sessionCleanupTimeout+rescueMargin)
	}
}

// An email of the sign-in goes out within five minutes of a crash: the queue looks every 30 seconds, a new pod needs a
// moment to take over from one that is gone, and the first repetition waits a second or two.
func TestAShortJobIsTakenUpAgainWithinFiveMinutes(t *testing.T) {
	const looksEvery, takesOver = 30 * time.Second, 30 * time.Second
	if total := rescueAfter + looksEvery + takesOver; total > 5*time.Minute {
		t.Errorf("a job without its pod waits up to %s", total)
	}
}

// The pod is killed when its time is over: the jobs have to be put back before that, with the wait before the stop and
// the closing of the connections and the traces (traceFlush in cmd/nacho) around it.
func TestThePodLeavesTheJobsTheirTimeToStop(t *testing.T) {
	const closing = 5 * time.Second
	content, err := os.ReadFile(filepath.Join("..", "..", "..", "..", ".infra", "templates", "server.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	seconds := func(expression string) time.Duration {
		t.Helper()
		found := regexp.MustCompile(expression).FindSubmatch(content)
		if found == nil {
			t.Fatalf("server.yaml has nothing that matches %s", expression)
		}
		n, err := strconv.Atoi(string(found[1]))
		if err != nil {
			t.Fatal(err)
		}
		return time.Duration(n) * time.Second
	}
	grace := seconds(`terminationGracePeriodSeconds: (\d+)`)
	before := seconds(`preStop:\s+sleep:\s+seconds: (\d+)`)
	if needed := before + StopTime + closing; grace < needed {
		t.Errorf("the pod has %s to end, stopping the jobs needs %s", grace, needed)
	}
}
