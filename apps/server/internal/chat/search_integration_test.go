//go:build integration

package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// archive is a space with enough messages that reading all of them is not how PostgreSQL finds a few: number i of
// 1 to archiveSize says "message", every second one "common", every 80th "seldom", every 10,000th "rare", and each one of
// 200 other words: PostgreSQL knows how often a beginning occurs only from a hundred frequent words on, as any real text
// has them. A smaller space next to it says the same. The conversations and members carry fixed names, of which id makes
// their IDs.
//
//	everywhere: a member of all conversations: the hall, the attic room and the cellar
//	attic:      a member of the attic room and the cellar alone, in each of which two messages of 1,000 are
const archiveSize = 50_000

func newArchive(t *testing.T) *testenv.DB {
	t.Helper()
	database := testenv.Database(t)
	owner := database.Owner(t)
	for _, statement := range []string{
		`insert into accounts (id, email, name) select md5(n)::uuid, n || '@example.com', n from unnest('{everywhere,attic}'::text[]) n`,
		`insert into spaces (id, slug, name, search_language) select md5(n)::uuid, n, n, 'en' from unnest('{archive,other}'::text[]) n`,
		`insert into memberships (space_id, id, account_id, role, status)
		 select md5(s)::uuid, md5(s || a)::uuid, md5(a)::uuid, 'member', 'active'
		 from unnest('{archive,other}'::text[]) s, unnest('{everywhere,attic}'::text[]) a`,
		`insert into conversations (space_id, id, kind, name)
		 select md5(s)::uuid, md5(s || c)::uuid, 'private', c from unnest('{archive,other}'::text[]) s, unnest('{hall,attic-room,cellar}'::text[]) c`,
		`insert into conversation_members (space_id, conversation_id, member_id)
		 select md5(s)::uuid, md5(s || c)::uuid, md5(s || a)::uuid
		 from unnest('{archive,other}'::text[]) s, (values ('hall', 'everywhere'), ('attic-room', 'everywhere'), ('attic-room', 'attic'), ('cellar', 'everywhere'), ('cellar', 'attic')) v (c, a)`,
		// The ID grows with the number, as it does with the time in the application.
		fmt.Sprintf(`insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, search_indexed)
		 select md5(s)::uuid, (lpad(to_hex(i), 12, '0') || substr(md5(s || i), 13))::uuid,
		        md5(s || case when i %% 1000 < 2 then 'attic-room' when i %% 1000 < 4 then 'cellar' else 'hall' end)::uuid, i,
		        md5(s || case when i %% 4 = 0 then 'attic' else 'everywhere' end)::uuid, gen_random_uuid(),
		        'message ' || i || case when i %% 2 = 0 then ' common' else '' end || case when i %% 80 = 0 then ' seldom' else '' end || case when i %% 10000 = 0 then ' rare' else '' end || ' word' || i %% 200, true
		 from (values ('archive', %d), ('other', 10000)) v (s, size), generate_series(1, size) i`, archiveSize),
		`insert into message_search (space_id, message_id, search) select space_id, id, to_tsvector('english', body) from messages`,
		// What PostgreSQL chooses a plan by; autovacuum gathers it in a real installation. It also sorts in what the index
		// of the words has only put on its list so far, which PostgreSQL would have to read through for every search.
		"vacuum analyze",
	} {
		if _, err := owner.Exec(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	return database
}

// named is the ID newArchive gives what has this name.
func named(t *testing.T, conn *pgx.Conn, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	if err := conn.QueryRow(t.Context(), "select md5($1)::uuid", name).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// inSpace runs work in a transaction on conn that is bound to a space, the way internal/tenant binds one.
func inSpace(t *testing.T, conn *pgx.Conn, spaceID uuid.UUID, work func(tx pgx.Tx)) {
	t.Helper()
	tx, err := conn.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "select set_config('nacho.space_id', $1, true)", spaceID.String()); err != nil {
		t.Fatal(err)
	}
	work(tx)
}

// read has PostgreSQL read a search.
func read(t *testing.T, conn dbgen.DBTX, language, text string) searchWords {
	t.Helper()
	words, err := readSearch(t.Context(), dbgen.New(conn), language, text)
	if err != nil {
		t.Fatalf("read %q: %v", text, err)
	}
	return words
}

// planNode is a step of a plan as PostgreSQL explains it.
type planNode struct {
	NodeType      string     `json:"Node Type"`
	Table         string     `json:"Relation Name"`
	Index         string     `json:"Index Name"`
	Rows          float64    `json:"Actual Rows"`
	Loops         float64    `json:"Actual Loops"`
	RemovedFilter float64    `json:"Rows Removed by Filter"`
	RemovedCheck  float64    `json:"Rows Removed by Index Recheck"`
	Plans         []planNode `json:"Plans"`
}

// each calls visit for the node and everything below it.
func (n planNode) each(visit func(planNode)) {
	visit(n)
	for _, below := range n.Plans {
		below.each(visit)
	}
}

// explained is what a search did: how often it read the index of the words, how many rows of the search index it
// looked at, whether it went on without candidates, whether it read messages by the index retention has for what is due
// in a conversation, and the plans to show when a test fails.
type explained struct {
	byWords int
	read    int
	wentOn  bool
	bySaid  bool
	plans   []string
}

func (e *explained) note(t *testing.T, notice *pgconn.Notice) {
	_, plan, found := strings.Cut(notice.Message, "plan:")
	if !found {
		return
	}
	var statement struct {
		Plan planNode `json:"Plan"`
	}
	if err := json.Unmarshal([]byte(plan), &statement); err != nil {
		t.Errorf("a plan that cannot be read: %v\n%s", err, plan)
		return
	}
	e.plans = append(e.plans, plan)
	e.wentOn = e.wentOn || strings.Contains(plan, "-- name: SearchMessages ")
	statement.Plan.each(func(node planNode) {
		if strings.HasSuffix(node.Index, "_search_idx") {
			e.byWords++
		}
		e.bySaid = e.bySaid || node.Index == "messages_said_idx"
		if strings.HasPrefix(node.Table, "search_entries") || node.Table == "message_search" {
			e.read += int((node.Rows + node.RemovedFilter + node.RemovedCheck) * node.Loops)
		}
	})
}

// A search uses the index of the words although row-level security applies to the application: before, it read every
// message of the space. The plans come from auto_explain, because explain itself does not look into a function.
func TestTheSearchUsesTheIndexOfTheWordsAsTheApplication(t *testing.T) {
	t.Parallel()
	database := newArchive(t)
	// auto_explain takes a superuser to load; everything after that runs as the application.
	admin := testenv.Admin(t)
	admin.Name = database.App.Name
	cfg, err := pgx.ParseConfig(db.DSN(admin, "nacho-test-explain"))
	if err != nil {
		t.Fatal(err)
	}
	var seen explained
	cfg.OnNotice = func(_ *pgconn.PgConn, notice *pgconn.Notice) { seen.note(t, notice) }
	conn, err := pgx.ConnectConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	space, everywhere, attic := named(t, conn, "archive"), named(t, conn, "archiveeverywhere"), named(t, conn, "archiveattic")
	for _, statement := range []string{
		"load 'auto_explain'",
		"set auto_explain.log_nested_statements = on",
		"set auto_explain.log_analyze = on",
		"set auto_explain.log_timing = off",
		"set auto_explain.log_format = json",
		"set auto_explain.log_level = notice",
		"set auto_explain.log_min_duration = 0",
		"set session authorization " + db.AppRole,
	} {
		if _, err := conn.Exec(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	var visible int
	if err := conn.QueryRow(t.Context(), "select count(*) from message_search").Scan(&visible); err != nil || visible != 0 {
		t.Fatalf("without a space the connection sees %d rows of the search index (%v): row-level security does not apply to it", visible, err)
	}

	const page = 21
	// How many of the latest messages nacho_find_messages looks through before it asks the index of the words.
	const lookedThrough = 10_000
	// More rounds than PostgreSQL plans with the words of a search before it may settle for one plan for all words.
	for round := range 8 {
		for _, tc := range []struct {
			words   string
			rows    int32
			hits    int
			byWords bool
			// most is how many rows of the search index the search may look at.
			most int
		}{
			{"rare", page, archiveSize / 10_000, true, lookedThrough + 100},
			{"rare common", page, archiveSize / 10_000, true, lookedThrough + 100},
			{"unheard", page, 0, true, lookedThrough},
			// The beginning of a rare word, as the word. That of a common one, as that.
			{"rar", page, archiveSize / 10_000, true, lookedThrough + 100},
			{"common rar", page, archiveSize / 10_000, true, lookedThrough + 100},
			{"com", page, page, false, lookedThrough + 2*(page+spareSearchCandidates)},
			// Every second message says it: the latest candidates are among the latest messages, without the 25,000
			// others.
			{"common", page, page, false, lookedThrough + 2*(page+spareSearchCandidates)},
			// So are the ones to rank, all of them among the candidates.
			{"rare", MaxRankedSearchResults + 1, archiveSize / 10_000, true, lookedThrough + 100},
			{"common", MaxRankedSearchResults + 1, MaxRankedSearchResults + 1, false, lookedThrough + 2*(MaxRankedSearchResults+1+spareSearchCandidates)},
		} {
			seen = explained{}
			var hits []uuid.UUID
			inSpace(t, conn, space, func(tx pgx.Tx) {
				hits, err = findMessages(t.Context(), dbgen.New(tx), dbgen.SearchMessagesParams{
					SearchLanguage: "en", Words: read(t, tx, "en", tc.words).any, MemberID: everywhere, SpaceID: space, BeforeID: uuid.Max, MaxRows: tc.rows,
				})
			})
			if err != nil {
				t.Fatalf("round %d, %q: %v", round, tc.words, err)
			}
			if len(hits) != tc.hits {
				t.Errorf("round %d, %q: %d hits, want %d", round, tc.words, len(hits), tc.hits)
			}
			if (seen.byWords > 0) != tc.byWords || seen.read > tc.most {
				t.Fatalf("round %d, %q: read the index of the words %d times and looked at %d messages, want at most %d\n%s",
					round, tc.words, seen.byWords, seen.read, tc.most, strings.Join(seen.plans, "\n"))
			}
			// It holds the ID last: for each candidate, PostgreSQL would read all of its conversation there.
			if seen.bySaid {
				t.Fatalf("round %d, %q: looked for the candidates in the index of retention\n%s", round, tc.words, strings.Join(seen.plans, "\n"))
			}
		}
	}

	// Somebody who reads hardly any of a word's hits has theirs among the candidates, of however many. While the space is
	// not complete in the partitions, the candidates are those of everybody: the second batch of them names the rest of
	// the hits if there are somewhat more than are ranked. Of a word that every message says, it does not, and the search
	// goes on without.
	owner := database.Owner(t)
	type readBy struct {
		words    string
		complete bool
	}
	for search, wentOn := range map[readBy]bool{
		{"seldom", true}: false, {"seld", true}: false, {"message", true}: false, {"mess", true}: false,
		{"seldom", false}: false, {"seld", false}: false, {"message", false}: true, {"mess", false}: true,
	} {
		unfilled := "insert into search_unfilled (space_id) values ($1) on conflict do nothing"
		if search.complete {
			unfilled = "delete from search_unfilled where space_id = $1"
		}
		if _, err := owner.Exec(t.Context(), unfilled, space); err != nil {
			t.Fatal(err)
		}
		seen = explained{}
		inSpace(t, conn, space, func(tx pgx.Tx) {
			_, err = findMessages(t.Context(), dbgen.New(tx), dbgen.SearchMessagesParams{
				SearchLanguage: "en", Words: read(t, tx, "en", search.words).any, MemberID: attic, SpaceID: space, BeforeID: uuid.Max, MaxRows: MaxRankedSearchResults + 1,
			})
		})
		if err != nil {
			t.Fatalf("%q: %v", search.words, err)
		}
		if seen.wentOn != wentOn {
			t.Errorf("%q in a space that is complete (%t): went on without candidates = %t, want %t", search.words, search.complete, seen.wentOn, wentOn)
		}
	}
}

// Whatever the candidates of the index leave open, the search finds the same as somebody who reads every message of
// the space, page by page, in the same order: for a member who may read hardly any of them, with every filter, and
// without what was deleted. So it does while the space is not complete in the partitions of the index.
func TestTheSearchFindsTheSameWhereverItsPagesEnd(t *testing.T) {
	t.Parallel()
	database := newArchive(t)
	owner := database.Owner(t)
	app, err := pgx.Connect(t.Context(), db.DSN(database.App, "nacho-test"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close(context.Background()) })
	space := named(t, owner, "archive")
	attic, hall := named(t, owner, "archiveattic-room"), named(t, owner, "archivehall")
	author := named(t, owner, "archiveattic")
	// The time of a message follows its number here, a minute apart.
	begin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	since, until := begin.Add(10_000*time.Minute), begin.Add(12_000*time.Minute)
	for _, statement := range []string{
		"update messages set created_at = '2026-01-01T00:00:00Z'::timestamptz + seq * interval '1 minute'",
		`insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key, status, message_id, position)
		 select space_id, gen_random_uuid(), conversation_id, author_id, 'notes.txt', 5, 'spaces/' || id, 'released', id, 1
		 from messages where seq % 5000 = 0`,
		"update messages set deleted_at = now(), body = '' where seq % 3500 = 0",
		// Every third has a link; of every ninth nobody knows yet, which counts as none.
		"update message_search x set has_link = case when m.seq % 9 = 0 then null else m.seq % 3 = 0 end from messages m where m.space_id = x.space_id and m.id = x.message_id",
		// Every fifth is a reply to the first message of its conversation.
		`update messages m set thread_root_id = r.id
		 from (select distinct on (conversation_id) conversation_id, space_id, id from messages order by conversation_id, seq) r
		 where r.conversation_id = m.conversation_id and r.space_id = m.space_id and r.id <> m.id and m.seq % 5 = 0`,
		// What an entry holds of its message never changes in the application, so nothing brings it over.
		`update search_entries e set created_at = m.created_at, is_reply = m.thread_root_id is not null
		 from messages m where m.space_id = e.space_id and m.id = e.message_id`,
		// Its messages stay in the index until it is purged.
		"update conversations set deleted_at = now() where name = 'cellar'",
	} {
		if _, err := owner.Exec(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	for name, tc := range map[string]struct {
		member, words string
		filter        dbgen.SearchMessagesParams
		where         string
		// least makes sure that the case has something to find.
		least int
	}{
		"hardly anything to read": {"attic", "common", dbgen.SearchMessagesParams{}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 2 = 0", 40},
		"a rare word":             {"attic", "rare", dbgen.SearchMessagesParams{}, "m.seq % 10000 = 0", 4},
		"a beginning":             {"attic", "comm", dbgen.SearchMessagesParams{}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 2 = 0", 40},
		"a rare beginning":        {"attic", "common rar", dbgen.SearchMessagesParams{}, "m.seq % 10000 = 0", 4},
		"a beginning in threads":  {"attic", "mess", dbgen.SearchMessagesParams{InThreads: true}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 5 = 0", 40},
		"a small conversation":    {"everywhere", "common", dbgen.SearchMessagesParams{ConversationID: &attic}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 2 = 0", 40},
		"none in a conversation":  {"everywhere", "rare", dbgen.SearchMessagesParams{ConversationID: &hall}, "false", 0},
		"an author in the attic":  {"attic", "message", dbgen.SearchMessagesParams{AuthorID: &author}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 4 = 0", 40},
		"long ago":                {"attic", "message", dbgen.SearchMessagesParams{Since: &since, Until: &until}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq >= 10000 and m.seq < 12000", 3},
		"with a file":             {"everywhere", "common", dbgen.SearchMessagesParams{HasFile: true}, "m.seq % 5000 = 0", 6},
		"with a link":             {"attic", "message", dbgen.SearchMessagesParams{HasLink: true}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 3 = 0 and m.seq % 9 <> 0", 20},
		"in threads":              {"attic", "message", dbgen.SearchMessagesParams{InThreads: true}, "m.conversation_id = md5('archiveattic-room')::uuid and m.seq % 5 = 0", 40},
		"links, files, threads":   {"everywhere", "common", dbgen.SearchMessagesParams{HasLink: true, HasFile: true, InThreads: true}, "m.seq % 15000 = 0 and m.seq % 9 <> 0", 2},
	} {
		t.Run(name, func(t *testing.T) {
			rows, err := owner.Query(t.Context(), "select m.id from messages m where m.space_id = $1 and m.deleted_at is null and "+tc.where+" order by m.id desc", space)
			if err != nil {
				t.Fatal(err)
			}
			want, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
			if err != nil {
				t.Fatal(err)
			}
			if len(want) < tc.least {
				t.Fatalf("only %d messages to find, want at least %d", len(want), tc.least)
			}
			search := tc.filter
			search.SearchLanguage = "en"
			inSpace(t, app, space, func(tx pgx.Tx) { search.Words = read(t, tx, "en", tc.words).any })
			search.SpaceID, search.MemberID, search.MaxRows = space, named(t, owner, "archive"+tc.member), 7
			for _, state := range []string{"delete from search_unfilled", "insert into search_unfilled (space_id) select id from spaces"} {
				if _, err := owner.Exec(t.Context(), state); err != nil {
					t.Fatal(err)
				}
				search.BeforeID = uuid.Max
				var got []uuid.UUID
				for {
					var hits []uuid.UUID
					inSpace(t, app, space, func(tx pgx.Tx) { hits, err = findMessages(t.Context(), dbgen.New(tx), search) })
					if err != nil {
						t.Fatal(err)
					}
					if len(hits) > int(search.MaxRows) {
						t.Fatalf("a page of %d messages, want at most %d", len(hits), search.MaxRows)
					}
					got = append(got, hits...)
					if len(hits) < int(search.MaxRows) {
						break
					}
					search.BeforeID = got[len(got)-1]
				}
				if !slices.Equal(got, want) {
					t.Errorf("after %q: found %d messages, want %d\n got %v\nwant %v", state, len(got), len(want), got, want)
				}
			}
		})
	}
}
