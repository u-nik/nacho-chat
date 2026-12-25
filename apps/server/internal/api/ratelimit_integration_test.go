//go:build integration

package api_test

import (
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// A person who acts too often in a short time is braked, with the time until the next action; another
// person and another kind of action are not (docs/specification.md 5.7).
func TestFrequentActionsAreBrakedPerAccountAndKind(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	channel := a.mainChannel(t, ada, acme)
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{
		ratelimit.Messages: {Burst: 2, Every: time.Hour},
		ratelimit.Search:   {Burst: 1, Every: time.Hour},
	}, nil))

	a.say(t, ada, acme, channel.Id, "eins")
	a.say(t, ada, acme, channel.Id, "zwei")
	braked := a.call(t, ada, http.MethodPost, conversationPath(acme, channel.Id, "/messages"), object{"clientId": uuid.NewString(), "body": "drei"})
	if !braked.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Fatalf("third message within the hour: status %d, body %q", braked.status, braked.body)
	}
	if wait, err := strconv.Atoi(braked.header.Get("Retry-After")); err != nil || wait < 3500 || wait > 3600 {
		t.Errorf("Retry-After %q, want about an hour in seconds", braked.header.Get("Retry-After"))
	}
	// Editing counts as sending: the same bucket.
	first := a.history(t, ada, acme, channel.Id, "")[0]
	if edit := a.call(t, ada, http.MethodPatch, conversationPath(acme, channel.Id, "/messages/", first.Id.String()), object{"body": "eins!"}); !edit.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("edit with an empty bucket: status %d, body %q", edit.status, edit.body)
	}
	// So does taking a file off a message.
	if removal := a.call(t, ada, http.MethodDelete, filePath(acme, uuid.New()), nil); !removal.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("removing a file with an empty bucket: status %d, body %q", removal.status, removal.body)
	}

	// Mia has her own bucket, and Ada may still search.
	a.say(t, mia, acme, channel.Id, "hallo")
	if found := a.search(t, ada, acme, "?query=eins"); found.status != http.StatusOK {
		t.Errorf("search after the messages were braked: status %d, body %q", found.status, found.body)
	}
	if again := a.search(t, ada, acme, "?query=eins"); !again.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("second search within the hour: status %d, body %q", again.status, again.body)
	}
	// Nothing of the third message was stored.
	if n := len(a.history(t, mia, acme, channel.Id, "")); n != 3 {
		t.Errorf("%d messages in the channel, want the two of Ada and the one of Mia", n)
	}
}

// The pages of the member list after the first have a bucket of their own: a client reads the list to the
// end to search in the browser, and for a large space that is one look at it, not a hundred actions
// (docs/specification.md 5.7).
func TestReadingTheMemberListToTheEndIsOneLookAtIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, a.person(t, "mia"), "member")
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{
		ratelimit.Members:     {Burst: 1, Every: time.Hour},
		ratelimit.MemberPages: {Burst: 3, Every: time.Hour},
	}, nil))

	first := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members?limit=1"), nil), http.StatusOK)
	if first.NextCursor == nil {
		t.Fatal("a page of one holds the whole space")
	}
	// The first page was the one look the bucket of the list allowed: another, a search or a page that only
	// pretends to follow is braked, while the bucket of the following pages still has room.
	for _, query := range []string{"/members?limit=1", "/members?query=mi", "/members?cursor=", "/members?query=mi&cursor=" + *first.NextCursor} {
		if braked := a.call(t, ada, http.MethodGet, spacePath(acme, query), nil); !braked.failed(t, http.StatusTooManyRequests, "rate_limited") {
			t.Errorf("%s after the first page: status %d, body %q", query, braked.status, braked.body)
		}
	}
	following := spacePath(acme, "/members?limit=1&cursor=", *first.NextCursor)
	for i := range 3 {
		if page := a.call(t, ada, http.MethodGet, following, nil); page.status != http.StatusOK {
			t.Fatalf("following page %d: status %d, body %q", i+1, page.status, page.body)
		}
	}
	if braked := a.call(t, ada, http.MethodGet, following, nil); !braked.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Errorf("following page beyond its bucket: status %d, body %q", braked.status, braked.body)
	}
}

// The audit log counts in the buckets of the member list: its first page in members, the pages after it in
// member_pages. Refreshing it or opening it again reloads every page loaded so far, and that must not use up
// what the pickers and mentions draw on (docs/specification.md 5.7).
func TestTheAuditLogCountsInTheBucketsOfTheMemberList(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.channel(t, ada, acme, "news", nil)
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{
		ratelimit.Members:     {Burst: 1, Every: time.Hour},
		ratelimit.MemberPages: {Burst: 1, Every: time.Hour},
	}, nil))

	first := into[openapi.AuditEventList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/audit-events?limit=1"), nil), http.StatusOK)
	if first.NextCursor == nil {
		t.Fatal("a page of one holds the whole log")
	}
	following := spacePath(acme, "/audit-events?limit=1&cursor=", *first.NextCursor)
	if page := a.call(t, ada, http.MethodGet, following, nil); page.status != http.StatusOK {
		t.Fatalf("second page: status %d, body %q", page.status, page.body)
	}
	for _, path := range []string{following, spacePath(acme, "/audit-events"), spacePath(acme, "/members")} {
		if braked := a.call(t, ada, http.MethodGet, path, nil); !braked.failed(t, http.StatusTooManyRequests, "rate_limited") {
			t.Errorf("%s after a first and a following page of the log: status %d, body %q", path, braked.status, braked.body)
		}
	}
}

// Rare actions are counted exactly where they are stored. A member announces at most 200 files an hour in
// a space, whatever became of them: taking one back does not give its place back. Waiting helps, so the
// answer is rate_limited and says how long: until the oldest of the 200 is an hour old.
func TestAMemberAnnouncesAtMostTwoHundredFilesAnHour(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	channel := a.mainChannel(t, ada, acme)
	// 199 of the last hour, one of them taken back, and one from before the hour. The times come from the
	// clock of the server, which counts by it; the one in the container may be a second or two off.
	now := time.Now()
	a.sql(t, `insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key, created_at, deleted_at)
		select $1, gen_random_uuid(), $2, m.id, 'f' || n, 1, 'test/' || gen_random_uuid(),
		       case when n = 200 then $4::timestamptz else $5::timestamptz end,
		       case when n = 1 then now() end
		from generate_series(1, 200) n, memberships m
		where m.space_id = $1 and m.account_id = $3`, acme.Id, channel.Id, ada.id, now.Add(-61*time.Minute), now.Add(-50*time.Minute))

	a.announce(t, ada, acme, channel.Id, "200.txt", 10)
	refused := a.call(t, ada, http.MethodPost, conversationPath(acme, channel.Id, "/files"), object{"name": "201.txt", "size": 10})
	if !refused.failed(t, http.StatusTooManyRequests, "rate_limited") {
		t.Fatalf("the 201st file within the hour: status %d, body %q", refused.status, refused.body)
	}
	if wait, err := strconv.Atoi(refused.header.Get("Retry-After")); err != nil || wait < 590 || wait > 600 {
		t.Errorf("Retry-After %q, want the ten minutes until the files of 50 minutes ago are an hour old", refused.header.Get("Retry-After"))
	}
	// The count belongs to the member: Mia still may.
	a.announce(t, mia, acme, channel.Id, "mia.txt", 10)
}

// A space has at most 1000 channels; archived ones count, deleted ones do not.
func TestASpaceHasAtMostAThousandChannels(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.sql(t, `insert into conversations (space_id, id, kind, name, archived_at)
		select $1, gen_random_uuid(), 'public', 'channel-' || n, case when n = 1 then now() end
		from generate_series(1, $2::int - (select count(*) from conversations where space_id = $1 and name is not null)::int) n`,
		acme.Id, chat.MaxChannelsPerSpace)

	refused := a.call(t, ada, http.MethodPost, spacePath(acme, "/channels"), object{"name": "one-more"})
	if !refused.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Fatalf("channel beyond the limit: status %d, body %q", refused.status, refused.body)
	}
	a.sql(t, "update conversations set deleted_at = now() where space_id = $1 and name = 'channel-2'", acme.Id)
	a.channel(t, ada, acme, "one-more", nil)
}
