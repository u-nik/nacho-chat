package lockorder

import (
	"strings"
	"testing"
)

// A small order: spaces, then channels with what hangs under them, then members.
var (
	smallRules = Rules{
		Kinds: []Kind{
			{Table: "spaces"},
			{Table: "channels"},
			{Table: "links", Under: "channels", By: "channel_id"},
			{Table: "marks", Under: "links", By: "link_id"},
			{Table: "members"},
			{Table: "river_job"},
			{Table: "settings", One: true},
		},
		Exceptions: []Exception{
			{Query: "Passed", Reason: "of a library"},
			{Query: "FixChannel", Table: "channels", After: []string{"members"}, Reason: "nobody waits for it"},
			{Query: "FixHeld", Table: "channels", After: []string{"members"}, Behind: Hold{Table: "spaces", Strength: NoKeyUpdate}, Reason: "one at a time in a space"},
			{Query: "SweepMembers", Table: "members", Reason: "nobody else locks two"},
			{Query: "MainChannel", Table: "channels", Held: "LockChannels", Reason: "one of those"},
		},
	}
	smallSchema = Schema{Keys: map[string][][]string{
		"spaces": {{"id"}}, "channels": {{"space_id", "id"}, {"token"}}, "links": {{"space_id", "id"}},
		"marks":   {{"space_id", "link_id", "position"}},
		"members": {{"space_id", "id"}}, "extras": {{"id"}},
	}}
)

type step struct {
	name, sql string
	args      []any
}

const (
	oneSpace      = "select 1 from spaces where id = $1 for update"
	oneChannel    = "select 1 from channels where space_id = $1 and id = $2 for update"
	shareChannel  = "select 1 from channels where space_id = $1 and id = $2 for share"
	channelsOf    = "select 1 from channels where space_id = $1 and kind = $2 order by id for update"
	oneMember     = "select 1 from members where space_id = $1 and id = $2 for no key update"
	unsorted      = "delete from members where space_id = $1 and kind = $2"
	linksOf       = "delete from links where space_id = $1 and channel_id = $2"
	skipsChannels = "select 1 from channels where kind = $1 for update skip locked"
)

func TestATransactionLocksInTheOrder(t *testing.T) {
	for name, test := range map[string]struct {
		steps []step
		want  string
	}{
		"in the order": {
			steps: []step{{"A", oneSpace, []any{"s"}}, {"B", oneChannel, []any{"s", "1"}}, {"C", oneMember, []any{"s", "1"}}},
		},
		"in the wrong order": {
			steps: []step{{"C", oneMember, []any{"s", "1"}}, {"B", oneChannel, []any{"s", "1"}}},
			want:  "B locks channels after C locked members",
		},
		"an exception": {
			steps: []step{{"C", oneMember, []any{"s", "1"}}, {"FixChannel", oneChannel, []any{"s", "1"}}},
		},
		"an exception behind another lock": {
			steps: []step{{"A", oneSpace, []any{"s"}}, {"C", oneMember, []any{"s", "1"}}, {"FixHeld", oneChannel, []any{"s", "1"}}},
		},
		"an exception without the lock it stands behind": {
			steps: []step{{"C", oneMember, []any{"s", "1"}}, {"FixHeld", oneChannel, []any{"s", "1"}}},
			want:  "FixHeld locks channels after C locked members",
		},
		"an exception with that lock too weak": {
			steps: []step{
				{"A", "select 1 from spaces where id = $1 for share", []any{"s"}}, {"C", oneMember, []any{"s", "1"}},
				{"FixHeld", oneChannel, []any{"s", "1"}},
			},
			want: "FixHeld locks channels after C locked members",
		},
		"another transaction has no part in the exception": {
			steps: []step{{"C", oneMember, []any{"s", "1"}}, {"FixSpace", oneSpace, []any{"s"}}},
			want:  "FixSpace locks spaces after C locked members",
		},
		"two of one kind in the order of their key": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"B", oneChannel, []any{"s", "2"}}},
		},
		"two of one kind the other way round": {
			steps: []step{{"B", oneChannel, []any{"s", "2"}}, {"B", oneChannel, []any{"s", "1"}}},
			want:  "B locks a row of channels after B locked one with a higher key",
		},
		"the same row again": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"C", oneMember, []any{"s", "1"}}, {"B2", oneChannel, []any{"s", "1"}}},
		},
		"the same row more strongly": {
			steps: []step{{"S", shareChannel, []any{"s", "1"}}, {"B", oneChannel, []any{"s", "1"}}},
			want:  "B locks a row of channels for update that the transaction holds only for share",
		},
		"several in the order of their key, twice": {
			steps: []step{{"D", channelsOf, []any{"s", "public"}}, {"D", channelsOf, []any{"s", "private"}}},
			want:  "D locks more rows of channels after D",
		},
		"several in the order of their key": {
			steps: []step{{"D", channelsOf, []any{"s", "public"}}},
		},
		"several in no order": {
			steps: []step{{"E", unsorted, []any{"s", "guest"}}},
			want:  "E locks several rows of members without the order of their key",
		},
		"the only row of its table, twice": {
			steps: []step{{"O", "update settings set name = $1", []any{"a"}}, {"P", "update settings set name = $1", []any{"b"}}},
		},
		"several in no order, as an exception": {
			steps: []step{{"SweepMembers", unsorted, []any{"s", "guest"}}},
		},
		"more of one kind, and nobody knows which": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"D", channelsOf, []any{"s", "public"}}},
			want:  "D locks more rows of channels after B",
		},
		"rows that a statement before has locked, which only an exception knows": {
			steps: []step{{"LockChannels", channelsOf, []any{"s", "public"}}, {"C", oneMember, []any{"s", "1"}}, {"MainChannel", channelsOf, []any{"s", "main"}}},
		},
		"without that statement, the exception does not count": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"MainChannel", channelsOf, []any{"s", "main"}}},
			want:  "MainChannel locks more rows of channels after B",
		},
		"under the row they belong to": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"C", oneMember, []any{"s", "1"}}, {"L", linksOf, []any{"s", "1"}}},
		},
		"what is under others has no place of its own among the kinds": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"L", linksOf, []any{"s", "1"}}, {"B", oneChannel, []any{"s", "2"}}},
		},
		"under a row that is under another": {
			steps: []step{
				{"B", oneChannel, []any{"s", "1"}},
				{"L", "update links set name = '' where space_id = $1 and channel_id = $2 and id = $3", []any{"s", "1", "7"}},
				{"M", "delete from marks where space_id = $1 and link_id = $2", []any{"s", "7"}},
			},
		},
		"without the row they belong to": {
			steps: []step{{"L", linksOf, []any{"s", "1"}}},
			want:  "L locks links without its row of channels",
		},
		"under another row": {
			steps: []step{{"B", oneChannel, []any{"s", "1"}}, {"L", linksOf, []any{"s", "2"}}},
			want:  "L locks links without its row of channels",
		},
		"under a row of its own": {
			steps: []step{{"N", "insert into channels (space_id, id) values ($1, $2)", []any{"s", "1"}}, {"L", linksOf, []any{"s", "1"}}},
		},
		"under another row than its own": {
			steps: []step{{"N", "insert into channels (space_id, id) values ($1, $2)", []any{"s", "1"}}, {"L", linksOf, []any{"s", "2"}}},
			want:  "L locks links without its row of channels",
		},
		"under a row that is only shared": {
			steps: []step{{"S", shareChannel, []any{"s", "1"}}, {"L", linksOf, []any{"s", "1"}}},
			want:  "L locks links without its row of channels",
		},
		"what waits for nobody": {
			steps: []step{{"C", oneMember, []any{"s", "1"}}, {"K", skipsChannels, []any{"public"}}},
		},
		"a row of its own": {
			steps: []step{
				{"N", "insert into channels (space_id, id) values ($1, $2)", []any{"s", "1"}},
				{"C", oneMember, []any{"s", "1"}},
				{"U", "update channels set kind = '' where space_id = $1 and id = $2", []any{"s", "1"}},
			},
		},
		"a row of its own, unless its name is taken": {
			steps: []step{
				{"N", "insert into channels (space_id, id, name) values ($1, $2, $3) on conflict (space_id, lower(name)) do nothing", []any{"s", "1", "x"}},
				{"C", oneMember, []any{"s", "1"}},
				{"U", "update channels set kind = '' where space_id = $1 and id = $2", []any{"s", "1"}},
			},
		},
		"a row that may have been there": {
			steps: []step{
				{"N", "insert into channels (space_id, id) values ($1, $2) on conflict (space_id, id) do nothing", []any{"s", "1"}},
				{"C", oneMember, []any{"s", "1"}},
				{"U", "update channels set kind = '' where space_id = $1 and id = $2", []any{"s", "1"}},
			},
			want: "U locks channels after C locked members",
		},
		"a table without a place": {
			steps: []step{{"X", "delete from extras where id = $1", []any{"1"}}},
			want:  "X locks extras, which is not in the order of locks",
		},
		"a statement that is passed over": {
			steps: []step{{"Passed", "delete from extras where id = $1", []any{"1"}}},
		},
		"one job": {
			steps: []step{{queuesJobs, queueing, []any{[]string{`{"a":2}`}, []string{"wake"}, [][]byte{{1}}}}},
		},
		"jobs in the order of what they are given": {
			steps: []step{{queuesJobs, queueing, []any{[]string{`{"a":1}`, `{"a":2}`}, []string{"wake", "wake"}, [][]byte{{9}, {1}}}}},
		},
		"jobs in another order": {
			steps: []step{{queuesJobs, queueing, []any{[]string{`{"a":2}`, `{"a":1}`}, []string{"wake", "wake"}, [][]byte{{1}, {9}}}}},
			want:  "JobInsertFastMany locks several rows of river_job without the order of their key",
		},
		"jobs without a unique key": {
			steps: []step{{queuesJobs, queueing, []any{[]string{`{"a":2}`, `{"a":1}`}, []string{"wake", "wake"}, [][]byte{nil, nil}}}},
		},
	} {
		t.Run(name, func(t *testing.T) {
			transaction := NewTransaction(smallRules, smallSchema)
			var found []Violation
			for _, step := range test.steps {
				locks, err := Locks(step.sql, nil)
				if err != nil {
					t.Fatal(err)
				}
				found = append(found, transaction.Run(step.name, step.sql, locks, step.args)...)
			}
			if test.want == "" {
				if len(found) > 0 {
					t.Errorf("found %q, want nothing", found)
				}
				return
			}
			if len(found) != 1 || !strings.HasPrefix(found[0].Message, test.want) {
				t.Errorf("found %q, want %q", found, test.want)
			}
		})
	}
}

// queueing is what the check reads of River's statement.
const queueing = `with raw as (select unnest($1::jsonb[]) AS args, unnest($2::text[]) AS kind, unnest($3::bytea[]) AS unique_key)
insert into river_job (args, kind, unique_key) select args, kind, unique_key from raw
on conflict (unique_key) do update set kind = river_job.kind`

func TestAViolationShowsHowTheTransactionGotThere(t *testing.T) {
	transaction := NewTransaction(smallRules, smallSchema)
	var found []Violation
	for _, step := range []step{{"C", oneMember, []any{"s", "1"}}, {"B", oneChannel, []any{"s", "1"}}} {
		locks, err := Locks(step.sql, nil)
		if err != nil {
			t.Fatal(err)
		}
		found = append(found, transaction.Run(step.name, step.sql, locks, step.args)...)
	}
	const want = "B locks channels after C locked members, which comes later in the order of locks\n" +
		"\tC: members for no key update\n\tB: channels for update"
	if len(found) != 1 || found[0].String() != want {
		t.Errorf("found %q, want %q", found, want)
	}
}
