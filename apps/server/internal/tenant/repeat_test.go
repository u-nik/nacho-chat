package tenant_test

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// repeated are the functions that run what they are given in a transaction, and once more after a deadlock (db.Repeat).
var repeated = []string{"InSpace", "InSpaceAsSystem", "AsAccount", "Unbound", "InTx", "Repeat"}

// TestARepeatedTransactionKeepsNothingOfItsFirstRun looks for variables outside a transaction that its second run could
// find as the first left them: a list that then has everything twice, or a result of something that never happened.
// A transaction that sets such a variable sets it on every way that ends well, or right at its beginning. One that only
// reads is no exception: a migration, which locks whole tables, can end in a deadlock with it.
func TestARepeatedTransactionKeepsNothingOfItsFirstRun(t *testing.T) {
	seen := 0
	for _, files := range server(t) {
		transactions, left := leftovers(files, ways(files))
		seen += transactions
		for _, found := range left {
			t.Error(found)
		}
	}
	if seen < 100 {
		t.Errorf("found %d transactions, want those of the whole server: have the ways into one got other names?", seen)
	}
}

// A transaction that begins in another way does not run once more after a deadlock.
func TestATransactionBeginsOnlyWhereItIsRepeated(t *testing.T) {
	var begins []string
	for _, files := range server(t) {
		for _, file := range files {
			ast.Inspect(file, func(node ast.Node) bool {
				if selector, ok := node.(*ast.SelectorExpr); ok && slices.Contains([]string{"Begin", "BeginTx", "BeginFunc", "BeginTxFunc"}, selector.Sel.Name) {
					begins = append(begins, filepath.ToSlash(positions.Position(file.Pos()).Filename)+": "+selector.Sel.Name)
				}
				return true
			})
		}
	}
	slices.Sort(begins)
	want := []string{"../../internal/db/tx.go: BeginFunc", "../../internal/tenant/tenant.go: BeginTx"}
	if !slices.Equal(begins, want) {
		t.Errorf("transactions begin in\n  %s\nwant\n  %s\nUse db.InTx, or one of the ways into a space (InSpace …): they run the transaction once more after a deadlock.",
			strings.Join(begins, "\n  "), strings.Join(want, "\n  "))
	}
}

var positions = token.NewFileSet()

// server returns the files of the server without the tests, by package.
func server(t *testing.T) map[string][]*ast.File {
	t.Helper()
	packages := map[string][]*ast.File{}
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		file, err := parser.ParseFile(positions, path, nil, 0)
		packages[filepath.Dir(path)] = append(packages[filepath.Dir(path)], file)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return packages
}

// ways are the names of the functions through which a package runs what they are given in a transaction: repeated, and
// those of its own that pass on what they are given to one of them.
func ways(files []*ast.File) []string {
	names := slices.Clone(repeated)
	for before := 0; before < len(names); {
		before = len(names)
		for _, file := range files {
			ast.Inspect(file, func(node ast.Node) bool {
				switch typed := node.(type) {
				case *ast.FuncDecl:
					if typed.Body != nil && !slices.Contains(names, typed.Name.Name) && passesOn(typed.Type, typed.Body, names) {
						names = append(names, typed.Name.Name)
					}
				case *ast.AssignStmt:
					for i, right := range typed.Rhs {
						literal, ok := right.(*ast.FuncLit)
						if !ok || i >= len(typed.Lhs) {
							continue
						}
						if name, ok := typed.Lhs[i].(*ast.Ident); ok && !slices.Contains(names, name.Name) && passesOn(literal.Type, literal.Body, names) {
							names = append(names, name.Name)
						}
					}
				}
				return true
			})
		}
	}
	return names
}

// passesOn reports whether a function runs one that it is given in a transaction.
func passesOn(function *ast.FuncType, body *ast.BlockStmt, names []string) bool {
	given := map[token.Pos]bool{}
	for _, field := range function.Params.List {
		if _, ok := field.Type.(*ast.FuncType); ok {
			for _, name := range field.Names {
				given[name.Pos()] = true
			}
		}
	}
	found := false
	ast.Inspect(body, func(node ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok || !slices.Contains(names, calledName(call)) {
			return true
		}
		for _, argument := range call.Args {
			ast.Inspect(argument, func(node ast.Node) bool {
				if name, ok := node.(*ast.Ident); ok && name.Obj != nil && given[name.Obj.Pos()] {
					found = true
				}
				return true
			})
		}
		return true
	})
	return found
}

// calledName is the name of the function or method that is called.
func calledName(call *ast.CallExpr) string {
	switch typed := call.Fun.(type) {
	case *ast.Ident:
		return typed.Name
	case *ast.SelectorExpr:
		return typed.Sel.Name
	}
	return ""
}

func TestLeftoversAreFound(t *testing.T) {
	for name, test := range map[string]struct {
		body string
		want string
	}{
		"set at the end":             {`result = load()`, ""},
		"added to":                   {`list = append(list, 1)`, "list"},
		"added to an earlier one":    {`list = append(old, 1)`, ""},
		"begun anew":                 {`list = nil; for range 3 { list = append(list, 1) }`, ""},
		"counted up":                 {`count++`, "count"},
		"a map":                      {`seen[1] = true`, "seen"},
		"set on one way only":        {`if gone() { return nil }; result = load()`, "result"},
		"set in a branch":            {`if gone() { result = load() }`, "result"},
		"set in both branches":       {`if gone() { result = load() } else { result = other() }`, ""},
		"an error ends it":           {`if gone() { return errors.New("gone") }; result = load()`, ""},
		"set with its error":         {`if result, err = try(); err != nil { return err }`, ""},
		"set in every case":          {`switch { case gone(): result = load(); default: result = other() }`, ""},
		"set in some cases":          {`switch { case gone(): result = load() }`, "result"},
		"set by a function in there": {`each(func() { result = load() })`, "result"},
		"a field":                    {`if gone() { result.name = "x" }`, "result.name"},
		"a field begun anew":         {`result.name = ""; if gone() { result.name = "x" }`, ""},
		"a field of a new one":       {`result = load(); if gone() { result.name = "x" }`, ""},
		"through one that passes on": {`return nil }); _ = part(func() error { list = append(list, 1)`, "list"},
	} {
		t.Run(name, func(t *testing.T) {
			source := "package p\nfunc f() { var list []int; count := 0; seen := map[int]bool{}; var result row; var err error\n" +
				"part := func(fn func() error) error { return tenants.InSpace(ctx, func() error { return fn() }) }\n" +
				"_ = tenants.InSpace(ctx, func() error { " + test.body + "\nreturn nil }) }"
			file, err := parser.ParseFile(positions, "p.go", source, 0)
			if err != nil {
				t.Fatal(err)
			}
			files := []*ast.File{file}
			_, left := leftovers(files, ways(files))
			if test.want == "" && len(left) > 0 || test.want != "" && (len(left) != 1 || !strings.Contains(left[0], " "+test.want+" ")) {
				t.Errorf("found %q, want %q", left, test.want)
			}
		})
	}
}

// leftovers returns how many transactions run in the files of a package and what their second run could find of the first.
func leftovers(files []*ast.File, names []string) (transactions int, found []string) {
	for _, file := range files {
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok || !slices.Contains(names, calledName(call)) {
				return true
			}
			for _, argument := range call.Args {
				body, ok := argument.(*ast.FuncLit)
				if !ok {
					continue
				}
				transactions++
				run := &secondRun{body: body, all: map[place]bool{}, stale: map[place]token.Pos{}}
				run.collect()
				if after, ends := run.block(body.Body.List, map[place]bool{}); !ends {
					run.succeed(after, body.End())
				}
				for _, left := range slices.SortedFunc(maps.Keys(run.stale), func(a, b place) int { return strings.Compare(a.String(), b.String()) }) {
					found = append(found, fmt.Sprintf("%s: a second run of the transaction may find %s as the first left it: set it at the beginning",
						positions.Position(run.stale[left]), left))
				}
			}
			return true
		})
	}
	return transactions, found
}

// place is a variable of the function around a transaction, or a field of one. The variable is told by where it is
// declared, as the parser finds it: without types it is wrong only about the keys of a composite literal, which no place
// here is.
type place struct {
	variable string
	declared token.Pos
	field    string
}

func (p place) String() string { return p.variable + p.field }

// secondRun follows the ways through a transaction. A set holds the places that are set anew on the way.
type secondRun struct {
	body  *ast.FuncLit
	all   map[place]bool
	stale map[place]token.Pos
}

// outer returns the place an expression stands for or lies in, if it is one outside the transaction. whole is false for
// a part of it, such as an entry of a map.
func (r *secondRun) outer(expression ast.Expr) (at place, whole, ok bool) {
	whole = true
	for {
		switch typed := expression.(type) {
		case *ast.Ident:
			if typed.Obj == nil || typed.Obj.Kind != ast.Var || typed.Name == "err" || (typed.Obj.Pos() >= r.body.Pos() && typed.Obj.Pos() < r.body.End()) {
				return place{}, false, false
			}
			at.variable, at.declared = typed.Name, typed.Obj.Pos()
			return at, whole, true
		case *ast.SelectorExpr:
			// Of a field in a field, the outer one counts.
			whole = whole && at.field == ""
			at.field = "." + typed.Sel.Name
			expression = typed.X
		case *ast.IndexExpr:
			at.field, whole = "", false
			expression = typed.X
		case *ast.StarExpr:
			at.field, whole = "", false
			expression = typed.X
		case *ast.ParenExpr:
			expression = typed.X
		default:
			return place{}, false, false
		}
	}
}

// anew reports whether a place, or the variable it is in, is set anew.
func anew(set map[place]bool, at place) bool {
	return set[at] || set[place{variable: at.variable, declared: at.declared}]
}

// collect finds every place outside that the transaction sets anywhere.
func (r *secondRun) collect() {
	ast.Inspect(r.body.Body, func(node ast.Node) bool {
		var set []ast.Expr
		switch typed := node.(type) {
		case *ast.AssignStmt:
			set = typed.Lhs
		case *ast.IncDecStmt:
			set = []ast.Expr{typed.X}
		}
		for _, left := range set {
			if at, _, ok := r.outer(left); ok {
				r.all[at] = true
			}
		}
		return true
	})
}

func (r *secondRun) mark(at place, position token.Pos) {
	if _, ok := r.stale[at]; !ok {
		r.stale[at] = position
	}
}

// succeed is a way that ends well: everything the transaction may set has to be set on it.
func (r *secondRun) succeed(set map[place]bool, position token.Pos) {
	for at := range r.all {
		if !anew(set, at) {
			r.mark(at, position)
		}
	}
}

func (r *secondRun) block(statements []ast.Stmt, set map[place]bool) (after map[place]bool, ends bool) {
	set = maps.Clone(set)
	for _, statement := range statements {
		if set, ends = r.statement(statement, set); ends {
			return set, true
		}
	}
	return set, false
}

func (r *secondRun) statement(statement ast.Stmt, set map[place]bool) (after map[place]bool, ends bool) {
	switch typed := statement.(type) {
	case *ast.AssignStmt:
		for i, left := range typed.Lhs {
			at, whole, ok := r.outer(left)
			if !ok || anew(set, at) {
				continue
			}
			uses := typed.Tok != token.ASSIGN
			for j, right := range typed.Rhs {
				// Several values from one call belong to each of the places.
				if len(typed.Rhs) == len(typed.Lhs) && i != j {
					continue
				}
				ast.Inspect(right, func(node ast.Node) bool {
					if name, ok := node.(*ast.Ident); ok && name.Obj != nil && name.Obj.Pos() == at.declared {
						uses = true
					}
					return true
				})
			}
			if uses {
				r.mark(at, left.Pos())
			}
			if whole {
				set[at] = true
			}
		}
	case *ast.IncDecStmt:
		if at, _, ok := r.outer(typed.X); ok && !anew(set, at) {
			r.mark(at, typed.Pos())
		}
	case *ast.BlockStmt:
		return r.block(typed.List, set)
	case *ast.LabeledStmt:
		return r.statement(typed.Stmt, set)
	case *ast.IfStmt:
		if typed.Init != nil {
			set, _ = r.statement(typed.Init, set)
		}
		if failed(typed.Cond) {
			return set, false
		}
		then, thenEnds := r.block(typed.Body.List, set)
		other, otherEnds := set, false
		if typed.Else != nil {
			other, otherEnds = r.statement(typed.Else, maps.Clone(set))
		}
		return join([]map[place]bool{then, other}, []bool{thenEnds, otherEnds})
	case *ast.ForStmt:
		r.block(typed.Body.List, set)
	case *ast.RangeStmt:
		r.block(typed.Body.List, set)
	case *ast.SwitchStmt:
		if typed.Init != nil {
			set, _ = r.statement(typed.Init, set)
		}
		return r.cases(typed.Body, set)
	case *ast.TypeSwitchStmt:
		return r.cases(typed.Body, set)
	case *ast.BranchStmt:
		return set, true
	case *ast.ReturnStmt:
		if len(typed.Results) == 1 && !refuses(typed.Results[0]) {
			r.succeed(set, typed.Pos())
		}
		return set, true
	}
	return set, false
}

func (r *secondRun) cases(body *ast.BlockStmt, set map[place]bool) (after map[place]bool, ends bool) {
	var sets []map[place]bool
	var ended []bool
	other := false
	for _, statement := range body.List {
		clause := statement.(*ast.CaseClause)
		other = other || clause.List == nil
		if len(clause.List) == 1 && failed(clause.List[0]) {
			continue
		}
		after, ends := r.block(clause.Body, set)
		sets, ended = append(sets, after), append(ended, ends)
	}
	if !other {
		sets, ended = append(sets, set), append(ended, false)
	}
	return join(sets, ended)
}

// join returns what is set on all the ways that go on.
func join(sets []map[place]bool, ended []bool) (after map[place]bool, ends bool) {
	ends = true
	for i, set := range sets {
		if ended[i] {
			continue
		}
		if ends {
			after, ends = maps.Clone(set), false
			continue
		}
		maps.DeleteFunc(after, func(at place, _ bool) bool { return !set[at] })
	}
	return after, ends
}

// failed reports whether a condition holds only with an error, which ends the transaction without a result.
func failed(condition ast.Expr) bool {
	compared, ok := condition.(*ast.BinaryExpr)
	if !ok || compared.Op != token.NEQ {
		return false
	}
	left, ok := compared.X.(*ast.Ident)
	right, isNil := compared.Y.(*ast.Ident)
	return ok && isNil && left.Name == "err" && right.Name == "nil"
}

// refuses reports whether what a transaction returns is an error for sure.
func refuses(result ast.Expr) bool {
	switch typed := result.(type) {
	case *ast.CallExpr:
		if selector, ok := typed.Fun.(*ast.SelectorExpr); ok {
			if name, ok := selector.X.(*ast.Ident); ok {
				return name.Name == "apierror" || name.Name == "errors" || (name.Name == "fmt" && selector.Sel.Name == "Errorf")
			}
		}
	case *ast.Ident:
		return strings.HasPrefix(typed.Name, "Err") || strings.HasPrefix(typed.Name, "err") && typed.Name != "err"
	case *ast.SelectorExpr:
		return strings.HasPrefix(typed.Sel.Name, "Err")
	case *ast.CompositeLit:
		return true
	}
	return false
}
