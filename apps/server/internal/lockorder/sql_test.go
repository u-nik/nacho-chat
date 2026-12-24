package lockorder

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// described writes locks in a short form: the table, the strength, and what else holds of it.
func described(locks []Lock) string {
	var all []string
	for _, lock := range locks {
		text := lock.Table + " " + lock.Strength.String()
		if lock.Creates {
			text = lock.Table + " new"
		}
		if lock.Skips {
			text += " skips"
		}
		if len(lock.Order) > 0 {
			text += " by " + strings.Join(lock.Order, ",")
		}
		var named []string
		for column, parameter := range lock.By {
			if parameter.Number == 0 {
				continue
			}
			list := ""
			if parameter.List {
				list = "s"
			}
			named = append(named, fmt.Sprintf("%s=$%d%s", column, parameter.Number, list))
		}
		slices.Sort(named)
		if len(named) > 0 {
			text += " " + strings.Join(named, " ")
		}
		all = append(all, text)
	}
	return strings.Join(all, "; ")
}

func TestLocksAreReadFromTheStatement(t *testing.T) {
	bodies := map[string]string{
		"nacho_end": "begin delete from calls where id = nacho_end.which; return 1; end",
	}
	for name, test := range map[string]struct{ sql, want string }{
		"only reads":        {"select * from messages where id = $1", ""},
		"for update":        {"select * from messages where id = $1 for update", "messages for update id=$1"},
		"for no key update": {"select * from messages m where m.id = $1 for no key update", "messages for no key update id=$1"},
		"for share":         {"select 1 from messages where id = $1 for share", "messages for share id=$1"},
		"for key share":     {"select 1 from messages where id = $1 for key share", "messages for key share id=$1"},
		"one table of two": {
			"select 1 from messages m join files f on f.message_id = m.id where f.id = $1 for update of f",
			"files for update id=$1",
		},
		"skip locked": {"select id from files where a = $1 limit 5 for update skip locked", "files for update skips a=$1"},
		"in an order": {
			"select id from files f where f.space_id = $1 and f.id = any($2::uuid[]) order by f.id for update",
			"files for update by id id=$2s space_id=$1",
		},
		"in another order than its key": {
			"select id from files order by created_at desc for update",
			"files for update",
		},
		"an update": {"update files set name = $2 where id = $1", "files for no key update id=$1"},
		"an update of several, locked first": {
			"update files d set name = '' where d.id in (select f.id from files f where f.a = $1 order by f.id for no key update)",
			"files for no key update by id a=$1; files for no key update",
		},
		"a delete": {"delete from files where id = $1 returning *", "files for update id=$1"},
		"an insert": {
			"insert into files (id, name) values ($1, $2)",
			"files new id=$1 name=$2",
		},
		"an insert that may change one": {
			"insert into files (id, name) values ($1, $2) on conflict (id) do update set name = excluded.name",
			"files for no key update id=$1",
		},
		"an insert that does nothing where another column is taken": {
			"insert into files (id, name) values ($1, $2) on conflict (lower(name)) where size > 0 do nothing returning id",
			"files new id=$1 name=$2",
		},
		"an insert that may do nothing": {
			"insert into files (id) values ($1) on conflict do nothing",
			"",
		},
		"in a with": {
			"with gone as (delete from files where id = $1 returning message_id) select * from gone",
			"files for update id=$1",
		},
		"a function of the schema": {"select nacho_end($1)", "calls for update"},
		"an advisory lock":         {"select pg_advisory_xact_lock(hashtextextended('starts:' || $1::text, 0))", "advisory locks for update"},
		"words in a text":          {"select 'x for update of y' from files -- for update\nwhere id = $1", ""},
	} {
		t.Run(name, func(t *testing.T) {
			locks, err := Locks(test.sql, bodies)
			if err != nil {
				t.Fatal(err)
			}
			if got := described(locks); got != test.want {
				t.Errorf("read  %q\nwant  %q", got, test.want)
			}
		})
	}
}

func TestAStatementThatEndsTooEarlyIsAnError(t *testing.T) {
	for _, sql := range []string{"select (1", "select 'x", "select 1) from files"} {
		if locks, err := Locks(sql, nil); err == nil {
			t.Errorf("%q was read as %q", sql, described(locks))
		}
	}
}
