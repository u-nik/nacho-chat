package authz_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Whoever compares a role with Admin decides what somebody may do a second time, beside this package, and misses every role
// that has the same permissions without being called so. The queries say it with the roles they are given (authz.RolesWith).
// The constant of the generated API types goes for the same.
func TestNothingElseComparesRolesWithAdmin(t *testing.T) {
	files := 0
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if entry.Name() == "authz" || entry.Name() == "openapi" || entry.Name() == "dbgen" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files++
		set := token.NewFileSet()
		file, err := parser.ParseFile(set, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(node ast.Node) bool {
			switch n := node.(type) {
			case *ast.SelectorExpr:
				if n.Sel.Name == "RoleAdmin" {
					t.Errorf("%s: names the role Admin; internal/authz answers what somebody may do", set.Position(n.Pos()))
				}
			case *ast.BasicLit:
				if n.Kind == token.STRING && strings.Trim(n.Value, "`\"") == "admin" {
					t.Errorf("%s: names the role Admin; internal/authz answers what somebody may do", set.Position(n.Pos()))
				}
			case *ast.CompositeLit:
				// Only As says what a role may: a literal with a role but without it is somebody who may nothing.
				if of, ok := n.Type.(*ast.SelectorExpr); ok && of.Sel.Name == "Member" && isAuthz(of.X) {
					for _, element := range n.Elts {
						if pair, ok := element.(*ast.KeyValueExpr); ok && pair.Key.(*ast.Ident).Name == "Role" {
							t.Errorf("%s: gives a member a role without what it allows; use Member.As", set.Position(n.Pos()))
						}
					}
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	queries, err := filepath.Glob("../db/queries/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range queries {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(raw), "'admin'") {
			t.Errorf("%s: names the role Admin; give the query the roles of authz.RolesWith", path)
		}
	}
	if files < 100 || len(queries) < 10 {
		t.Fatalf("found %d files and %d queries; the test does not see the server any more", files, len(queries))
	}
}

func isAuthz(expr ast.Expr) bool {
	name, ok := expr.(*ast.Ident)
	return ok && name.Name == "authz"
}
