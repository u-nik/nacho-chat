package tenant_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// deletionAlone is the code that asks whether a space is deleted without asking whether it is suspended. Everywhere else
// a space that is not in use is either (tenant.InUse), so that nothing goes on in a suspended space only because nobody
// thought of it.
var deletionAlone = []string{
	// What is said about the deletion itself, next to the suspension.
	"internal/spaces/export.go: ExportSpace",
	"internal/spaces/export.go: exportOwnPart",
	"internal/spaces/spaces.go: List",
	"internal/spaces/spaces.go: deletionView",
	// Deleting and restoring, which a suspension does not keep an owner or a platform admin from.
	"internal/spaces/platform.go: DeleteAsPlatformAdmin",
	"internal/spaces/spaces.go: Restore",
	// Who hears that a space is back, suspended or not.
	"internal/spaces/restore.go: RestoreNotifyWorker.Work",
}

func TestWhoAsksForTheDeletionOfASpaceAsksForItsSuspension(t *testing.T) {
	const root = "../.."
	found := map[string]bool{}
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		if strings.HasPrefix(relative, "internal/tenant/") || strings.HasPrefix(relative, "internal/db/dbgen/") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		for _, decl := range file.Decls {
			function, ok := decl.(*ast.FuncDecl)
			if !ok || function.Body == nil {
				continue
			}
			name := function.Name.Name
			if on := receiver(function); on != "" && on != "Service" {
				name = on + "." + name
			}
			ast.Inspect(function.Body, func(node ast.Node) bool {
				used, ok := node.(*ast.SelectorExpr)
				if ok && used.Sel.Name == "DeletedAt" && namesASpace(used.X) {
					found[relative+": "+name] = true
				}
				return true
			})
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	want := slices.Sorted(slices.Values(deletionAlone))
	if got := slices.Sorted(maps.Keys(found)); !slices.Equal(got, want) {
		t.Errorf("the deletion of a space alone is asked for in\n  %s\nwant\n  %s\nA suspended space is not in use either: ask tenant.InUse, or list the function here with the reason.",
			strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

// namesASpace goes by the name: the row of a space is called space or Space wherever it is read.
func namesASpace(expr ast.Expr) bool {
	switch typed := expr.(type) {
	case *ast.Ident:
		return strings.EqualFold(typed.Name, "space")
	case *ast.SelectorExpr:
		return typed.Sel.Name == "Space"
	}
	return false
}

// queriesOfDeletionAlone is the same for the queries. The views and functions of the schema are in
// TestTheSchemaLeavesOutSuspendedSpaces.
var queriesOfDeletionAlone = []string{
	// Deleting and restoring.
	"spaces.sql: MarkSpaceDeleted", "spaces.sql: RestoreSpace",
	// The switcher shows a suspended space to its members, and it counts toward their limit; the page after the last one
	// follows the order of the first.
	"spaces.sql: CountOwnActiveMemberships", "spaces.sql: ListSpacesOfAccount",
	// Whoever is its last owner keeps their account until there is another or the space is deleted.
	"memberships.sql: ListOwnOwnedSpaces",
	// The access request names each space with its deletion.
	"export.sql: ListSpacesForExport",
}

var (
	queryName = regexp.MustCompile(`(?m)^-- name: (\w+)`)
	comment   = regexp.MustCompile(`(?m)--.*$`)
	// asSpaces is a table of spaces in a query with the name it goes by there, if any.
	asSpaces = regexp.MustCompile(`\b(?:from|join|update|into)\s+spaces\b(?:\s+(?:as\s+)?([a-z]\w*))?`)
)

// asksForDeletionAlone reports whether a statement asks for the deletion of a space and not for its suspension.
func asksForDeletionAlone(statement string) bool {
	statement = comment.ReplaceAllString(statement, "")
	for _, match := range asSpaces.FindAllStringSubmatch(statement, -1) {
		column := `(?:^|[^.\w])deleted_at\b`
		if alias := match[1]; alias != "" && alias != "set" && alias != "where" && alias != "on" {
			column = `\b` + alias + `\.deleted_at\b`
		}
		if regexp.MustCompile(column).MatchString(statement) && !strings.Contains(statement, "suspended_at") {
			return true
		}
	}
	return false
}

func TestQueriesThatLeaveOutDeletedSpacesLeaveOutSuspendedOnes(t *testing.T) {
	files, err := filepath.Glob("../db/queries/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no queries found: %v", err)
	}
	var got []string
	for _, path := range files {
		text, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		names := queryName.FindAllSubmatchIndex(text, -1)
		for i, at := range names {
			end := len(text)
			if i+1 < len(names) {
				end = names[i+1][0]
			}
			if asksForDeletionAlone(string(text[at[1]:end])) {
				got = append(got, filepath.Base(path)+": "+string(text[at[2]:at[3]]))
			}
		}
	}
	slices.Sort(got)
	want := slices.Sorted(slices.Values(queriesOfDeletionAlone))
	if !slices.Equal(got, want) {
		t.Errorf("the deletion of a space alone is asked for in\n  %s\nwant\n  %s\nA suspended space is not in use either: ask for suspended_at as well, or list the query here with the reason.",
			strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}
