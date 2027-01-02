package locale

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The code names every text by its key, and nothing else checks a string: a key without a text would be an e-mail with a
// hole, and an argument with another name a sentence with one. A key that stands anywhere else than in a call of Say (the
// table of the commands) is said without arguments, so its text takes none. A text that nothing names is one that
// translators work on for nobody.
func TestTheCodeAndTheTextsKnowEachOther(t *testing.T) {
	texts, groups := In(Fallback).byKey, []string{}
	for key := range texts {
		group, _, _ := strings.Cut(key, ".")
		groups = append(groups, group)
	}
	looksLikeKey := regexp.MustCompile(`^(` + strings.Join(slices.Compact(slices.Sorted(slices.Values(groups))), "|") + `)\.[a-zA-Z0-9_.]+$`)

	named, calls := map[string]bool{}, 0
	eachFile(t, func(positions *token.FileSet, path string, file *ast.File) {
		// The literals that are the key of a call, whose arguments the call shows.
		called := map[*ast.BasicLit]bool{}
		ast.Inspect(file, func(node ast.Node) bool {
			switch n := node.(type) {
			case *ast.CallExpr:
				selector, ok := n.Fun.(*ast.SelectorExpr)
				if !ok || selector.Sel.Name != "Say" || len(n.Args) == 0 {
					return true
				}
				calls++
				at := positions.Position(n.Pos())
				key, isLiteral := n.Args[0].(*ast.BasicLit)
				if !isLiteral {
					switch n.Args[0].(type) {
					case *ast.Ident, *ast.SelectorExpr:
						if len(n.Args) > 1 {
							t.Errorf("%s: says a text with arguments whose key does not stand there", at)
						}
					default:
						t.Errorf("%s: puts the key of a text together, which no test can follow", at)
					}
					return true
				}
				called[key] = true
				if text, ok := texts[unquoted(key)]; ok {
					if got, want := argumentNames(n.Args[1:]), takes(t, text); !slices.Equal(got, want) {
						t.Errorf("%s: %s takes %q and gets %q", at, unquoted(key), want, got)
					}
				} else {
					t.Errorf("%s: there is no text %s", at, unquoted(key))
				}
			case *ast.BasicLit:
				key := unquoted(n)
				if n.Kind != token.STRING || !looksLikeKey.MatchString(key) {
					return true
				}
				named[key] = true
				text, ok := texts[key]
				if !ok && !called[n] {
					t.Errorf("%s: there is no text %s", positions.Position(n.Pos()), key)
				}
				if ok && !called[n] && len(takes(t, text)) > 0 {
					t.Errorf("%s: %s takes arguments, so it stands only where it is said", positions.Position(n.Pos()), key)
				}
			}
			return true
		})
	})
	for _, key := range slices.Sorted(maps.Keys(texts)) {
		if !named[key] {
			t.Errorf("nothing says %s", key)
		}
	}
	if calls < 50 {
		t.Errorf("found %d calls of Say, want those of the whole server: has it another name?", calls)
	}
}

// A comparison with a language chooses a text in a way that no file with texts can add to. The templates of workflows are
// written in two languages only (docs/specification.md 3.25).
func TestNothingElseKnowsOneLanguage(t *testing.T) {
	eachFile(t, func(positions *token.FileSet, path string, file *ast.File) {
		if strings.HasPrefix(path, "internal/locale/") || path == "internal/workflows/templates.go" {
			return
		}
		ast.Inspect(file, func(node ast.Node) bool {
			switch n := node.(type) {
			case *ast.SelectorExpr:
				if from, ok := n.X.(*ast.Ident); ok && from.Name == "locale" && (n.Sel.Name == "German" || n.Sel.Name == "French") {
					t.Errorf("%s: names a language; what the server says belongs into internal/locale/messages", positions.Position(n.Pos()))
				}
			case *ast.BasicLit:
				if name := unquoted(n); n.Kind == token.STRING && name != Fallback && slices.Contains(Languages, name) {
					t.Errorf("%s: names a language; what the server says belongs into internal/locale/messages", positions.Position(n.Pos()))
				}
			}
			return true
		})
	})
}

// eachFile calls use for the code of the server, without tests and what is generated.
func eachFile(t *testing.T, use func(positions *token.FileSet, path string, file *ast.File)) {
	t.Helper()
	files, positions := 0, token.NewFileSet()
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && slices.Contains([]string{"openapi", "dbgen", "apptest"}, entry.Name()) {
			return filepath.SkipDir
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files++
		file, err := parser.ParseFile(positions, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		use(positions, strings.TrimPrefix(filepath.ToSlash(path), "../../"), file)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if files < 100 {
		t.Fatalf("found %d files; the test does not see the server any more", files)
	}
}

func unquoted(literal *ast.BasicLit) string {
	value, err := strconv.Unquote(literal.Value)
	if err != nil {
		return ""
	}
	return value
}

// argumentNames returns the names in what a call gives a text, in alphabetical order.
func argumentNames(args []ast.Expr) []string {
	names := []string{}
	for i, arg := range args {
		if i%2 == 1 {
			continue
		}
		literal, ok := arg.(*ast.BasicLit)
		if !ok || i+1 == len(args) {
			names = append(names, "?")
			continue
		}
		names = append(names, unquoted(literal))
	}
	slices.Sort(names)
	return names
}

func takes(t *testing.T, message text) []string {
	t.Helper()
	arguments, err := argumentsOf(message.elements)
	if err != nil {
		t.Fatal(err)
	}
	return append([]string{}, slices.Sorted(maps.Keys(arguments))...)
}
