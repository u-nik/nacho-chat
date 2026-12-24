package lockorder

import (
	"go/ast"
	"go/parser"
	gotoken "go/token"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
)

// statements returns the SQL of every query of the server by its name, as sqlc wrote it.
func statements(t *testing.T) map[string]string {
	t.Helper()
	files, err := filepath.Glob("../db/dbgen/*.sql.go")
	if err != nil {
		t.Fatal(err)
	}
	all := map[string]string{}
	for _, path := range files {
		file, err := parser.ParseFile(gotoken.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			literal, ok := node.(*ast.BasicLit)
			if !ok || literal.Kind != gotoken.STRING {
				return true
			}
			sql, err := strconv.Unquote(literal.Value)
			if err != nil {
				t.Fatal(err)
			}
			if name := nameOf(sql); name != "" {
				all[name] = sql
			}
			return true
		})
	}
	if len(all) < 500 {
		t.Fatalf("found %d queries, want those of the whole server: does sqlc write them in another way?", len(all))
	}
	return all
}

// Also a query that no integration test runs locks only what has a place in the order.
func TestEveryQueryLocksWhatHasAPlace(t *testing.T) {
	for name, sql := range statements(t) {
		locks, err := Locks(sql, nil)
		if err != nil {
			t.Errorf("%s cannot be read: %v", name, err)
		}
		for _, lock := range locks {
			if !lock.Creates && Order.position(lock.Table) < 0 && !Order.passes(name) {
				t.Errorf("%s locks %s, which is not in the order of locks: give it its place in Order", name, lock.Table)
			}
		}
	}
}

func TestTheOrderIsConsistent(t *testing.T) {
	for i, kind := range Order.Kinds {
		if Order.position(kind.Table) != i {
			t.Errorf("%s has two places", kind.Table)
		}
		if above := Order.position(kind.Under); kind.Under != "" && (above < 0 || above > i) {
			t.Errorf("%s is under %s, which has to come before it", kind.Table, kind.Under)
		}
		if (kind.Under == "") != (kind.By == "") {
			t.Errorf("%s: a kind under another one names the column that leads there", kind.Table)
		}
	}
}

// An exception for a statement that is gone, or for a kind that has another name now, would cover something else one day.
func TestEveryExceptionStandsForSomething(t *testing.T) {
	queries := statements(t)
	kind := func(name string) bool { return Order.position(name) >= 0 }
	query := func(name string) bool { return queries[name] != "" }
	for _, e := range Order.Exceptions {
		if e.Reason == "" {
			t.Errorf("the exception for %s has no reason", e.Query)
		}
		if e.Table == "" {
			if len(e.After) > 0 || (e.Behind != Hold{}) || e.Held != "" || !slices.ContainsFunc(ofRiver, func(r Exception) bool { return r.Query == e.Query }) {
				t.Errorf("the check passes over %s as a whole: only a library's statement may", e.Query)
			}
			continue
		}
		if !query(e.Query) {
			t.Errorf("no query has the name %s", e.Query)
		}
		if !kind(e.Table) {
			t.Errorf("the exception for %s names %s, which has no place in the order", e.Query, e.Table)
		}
		if (e.Behind != Hold{}) && (!kind(e.Behind.Table) || e.Behind.Strength == 0 || e.Held != "") {
			t.Errorf("the exception for %s has to stand behind a lock on a kind of row", e.Query)
		}
		if e.Held != "" && (!query(e.Held) || len(e.After) > 0) {
			t.Errorf("the exception for %s after %s is for one query that has locked the same rows", e.Query, e.Held)
		}
		for _, after := range e.After {
			if !kind(after) && !query(after) {
				t.Errorf("the exception for %s names %s, which is neither a kind of row nor a query", e.Query, after)
			}
		}
	}
}
