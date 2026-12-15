package audit_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
)

// Every action the package defines is in Actions: the API description and the texts of the clients follow
// that list (docs/specification.md 3.15), and an action missing there would reach a reader without a text.
func TestActionsListsEveryAction(t *testing.T) {
	file, err := parser.ParseFile(token.NewFileSet(), "audit.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var defined []string
	for _, decl := range file.Decls {
		group, ok := decl.(*ast.GenDecl)
		if !ok || group.Tok != token.CONST {
			continue
		}
		for _, spec := range group.Specs {
			for _, value := range spec.(*ast.ValueSpec).Values {
				literal, ok := value.(*ast.BasicLit)
				if !ok || literal.Kind != token.STRING {
					continue
				}
				text, err := strconv.Unquote(literal.Value)
				if err != nil {
					t.Fatal(err)
				}
				// Actions are named "<object>.<what happened>"; the kinds of targets have no dot.
				if strings.Contains(text, ".") {
					defined = append(defined, text)
				}
			}
		}
	}
	if len(defined) < 20 {
		t.Fatalf("found only %d actions in audit.go; the test no longer finds them", len(defined))
	}
	listed := slices.Clone(audit.Actions)
	slices.Sort(defined)
	slices.Sort(listed)
	if !slices.Equal(defined, slices.Compact(listed)) {
		t.Errorf("audit.go defines %v, Actions lists %v", defined, listed)
	}
}
