// Package lockorder checks that every transaction locks its rows in one order, so that two of them never wait for each
// other. The order is a table (Order); the integration tests watch every statement of the server and fail when a
// transaction breaks it (Watch, internal/testenv).
//
// The check reads the locks out of the text of a statement and out of its parameters. It does not see what PostgreSQL
// locks beyond that: the row a foreign key refers to, for key share, when a row is inserted, and what goes with a
// deleted row (on delete cascade).
package lockorder

import (
	"cmp"
	"encoding/hex"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
)

// Schema is what the check has to know of the database.
type Schema struct {
	// Keys are the columns of the unique indexes of each table, the primary key first.
	Keys map[string][][]string
	// Functions are the bodies of the functions by name.
	Functions map[string]string
}

// Violation is a lock that breaks the rule.
type Violation struct {
	Query, Table string
	// After is what the transaction had locked before: a kind of row, or a statement that locked rows of the same kind.
	After   string
	Message string
	// Steps are the statements of the transaction that locked rows, up to this one.
	Steps []string
}

func (v Violation) String() string {
	return v.Message + "\n\t" + strings.Join(v.Steps, "\n\t")
}

const spaceColumn = "space_id"

// held is what a transaction has locked of one kind.
type held struct {
	// rows are those whose primary key the statements named, with how they are locked.
	rows map[string]Strength
	// highest is the last of them in the order of their keys.
	highest string
	// some is set once a statement has locked rows that only the database knows.
	some     bool
	strength Strength
	queries  []string
}

// Transaction follows the locks of one transaction.
type Transaction struct {
	rules  Rules
	schema Schema
	held   map[string]*held
	// own are the rows it has created.
	own map[string]map[string]bool
	// ran are the statements with their parameters, names the names of those before the one that runs.
	ran   map[string]bool
	names []string
	steps []string
}

// NewTransaction begins to follow a transaction.
func NewTransaction(rules Rules, schema Schema) *Transaction {
	return &Transaction{rules: rules, schema: schema, held: map[string]*held{}, own: map[string]map[string]bool{}, ran: map[string]bool{}}
}

// Run takes the next statement of the transaction, which locks what locks says (Locks), and returns how it breaks the
// rule.
func (t *Transaction) Run(name, sql string, locks []Lock, args []any) []Violation {
	if len(locks) == 0 || t.rules.passes(name) {
		return nil
	}
	var jobs []string
	if name == queuesJobs {
		if jobs = uniqueJobs(sql, args); len(jobs) == 0 {
			return nil
		}
	}
	// The same statement once more locks the same rows.
	again := name + "\x00" + sql + "\x00" + plain(reflect.ValueOf(args))
	if t.ran[again] {
		return nil
	}
	t.ran[again] = true

	var found []Violation
	var here []string
	step := name + ":"
	for _, lock := range locks {
		if !lock.Creates {
			step += " " + lock.Table + " " + lock.Strength.String()
			if lock.Skips {
				step += " skip locked"
			}
		}
		if jobs != nil {
			found = append(found, t.check(name, lock, args, jobs, slices.IsSorted(jobs), here)...)
		} else {
			found = append(found, t.take(name, lock, args, here)...)
		}
		if !lock.Creates {
			here = append(here, lock.Table)
		}
	}
	if len(here) > 0 {
		t.steps = append(t.steps, step)
	}
	t.names = append(t.names, name)
	for i := range found {
		found[i].Steps = slices.Clone(t.steps)
	}
	return found
}

// take adds one lock of a statement; here are the kinds the same statement has locked before.
func (t *Transaction) take(name string, lock Lock, args []any, here []string) []Violation {
	rows, single := t.rows(lock, args)
	if lock.Creates {
		// In the way of its own key, there is a row of somebody else with that key.
		keys := t.schema.Keys[lock.Table]
		if len(lock.Conflict) > 0 && (len(keys) == 0 || !slices.ContainsFunc(keys[0], func(column string) bool { return !slices.Contains(lock.Conflict, column) })) {
			return nil
		}
		if t.own[lock.Table] == nil {
			t.own[lock.Table] = map[string]bool{}
		}
		for _, row := range rows {
			t.own[lock.Table][row] = true
		}
		return nil
	}
	return t.check(name, lock, args, rows, single || t.sorted(lock), here)
}

// check compares one lock with those before it. rows are those it names, if it names them all; sorted is whether it
// locks them in the order of their key.
func (t *Transaction) check(name string, lock Lock, args []any, rows []string, sorted bool, here []string) []Violation {
	position := t.rules.position(lock.Table)
	if position < 0 {
		return []Violation{{Query: name, Table: lock.Table, Message: fmt.Sprintf(
			"%s locks %s, which is not in the order of locks: give it its place in lockorder.Order", name, lock.Table)}}
	}
	kind := t.rules.Kinds[position]
	if len(rows) > 0 && !slices.ContainsFunc(rows, func(row string) bool { return !t.own[lock.Table][row] }) {
		return nil
	}

	var found []Violation
	violate := func(after, format string, values ...any) {
		if !t.rules.excepts(name, lock.Table, after, t.holds) {
			found = append(found, Violation{Query: name, Table: lock.Table, After: after, Message: fmt.Sprintf(format, values...)})
		}
	}
	defer t.hold(name, lock, rows)
	if kind.Under != "" {
		if !lock.Skips && !slices.Contains(here, lock.Table) && !t.under(kind, lock, args) {
			violate("", "%s locks %s without its row of %s, which everybody locks first", name, lock.Table, kind.Under)
		}
		return found
	}

	before := t.held[lock.Table]
	if t.rules.locked(name, lock.Table, func(statement string) bool {
		return slices.Contains(t.names, statement) || (statement == name && slices.Contains(here, lock.Table))
	}) {
		return found
	}
	if before != nil && t.covered(before, lock, rows, here) {
		for _, row := range rows {
			if s := before.rows[row]; (s == KeyShare && lock.Strength == Update) || (s == Share && lock.Strength >= NoKeyUpdate) {
				violate(before.queries[0], "%s locks a row of %s %s that the transaction holds only %s: two that do so wait for each other",
					name, lock.Table, lock.Strength, s)
			}
		}
		return found
	}
	// What waits for nobody closes no circle.
	if lock.Skips {
		return nil
	}
	for _, table := range slices.SortedFunc(maps.Keys(t.held), func(a, b string) int {
		return cmp.Compare(t.rules.position(a), t.rules.position(b))
	}) {
		if at := t.rules.position(table); at > position && t.rules.Kinds[at].Under == "" {
			violate(table, "%s locks %s after %s locked %s, which comes later in the order of locks", name, lock.Table, t.held[table].queries[0], table)
		}
	}
	if before != nil {
		for _, query := range before.queries {
			switch {
			case len(rows) == 0 || before.some:
				violate(query, "%s locks more rows of %s after %s, and nothing shows that they are in the order of their keys", name, lock.Table, query)
			case slices.Min(rows) < before.highest:
				violate(query, "%s locks a row of %s after %s locked one with a higher key", name, lock.Table, query)
			}
		}
	}
	if !sorted {
		violate("", "%s locks several rows of %s without the order of their key", name, lock.Table)
	}
	return found
}

// holds reports whether the transaction has locked, or created, a row of a kind.
func (t *Transaction) holds(lock Hold) bool {
	now := t.held[lock.Table]
	return len(t.own[lock.Table]) > 0 || (now != nil && now.strength >= lock.Strength)
}

// covered reports whether the transaction holds the rows of a lock already. An update or a delete after a statement
// that locked rows only the database knows is taken for one of these.
func (t *Transaction) covered(before *held, lock Lock, rows, here []string) bool {
	if lock.Write && (before.some || slices.Contains(here, lock.Table)) {
		return true
	}
	return len(rows) > 0 && !slices.ContainsFunc(rows, func(row string) bool { return before.rows[row] == 0 })
}

// hold notes what a statement has locked.
func (t *Transaction) hold(name string, lock Lock, rows []string) {
	now := t.held[lock.Table]
	if now == nil {
		now = &held{rows: map[string]Strength{}}
		t.held[lock.Table] = now
	}
	now.strength = max(now.strength, lock.Strength)
	now.some = now.some || len(rows) == 0
	if !slices.Contains(now.queries, name) {
		now.queries = append(now.queries, name)
	}
	for _, row := range rows {
		now.rows[row] = max(now.rows[row], lock.Strength)
		now.highest = max(now.highest, row)
	}
}

// under reports whether the transaction holds the row above the ones a lock takes for itself.
func (t *Transaction) under(kind Kind, lock Lock, args []any) bool {
	parent := t.held[kind.Under]
	parameter, named := lock.By[kind.By]
	if named && parameter.Number > 0 && parameter.Number <= len(args) {
		rows := parts(args[parameter.Number-1], parameter.List)
		if !slices.ContainsFunc(rows, func(row string) bool {
			return !t.own[kind.Under]["/"+row] && (parent == nil || parent.rows["/"+row] < NoKeyUpdate)
		}) {
			return true
		}
		if parent == nil || !parent.some {
			return false
		}
	}
	return (parent != nil && parent.strength >= NoKeyUpdate) || len(t.own[kind.Under]) > 0
}

// rows returns the primary keys of the rows a lock names, if it names them all, and whether it is one row at the most.
func (t *Transaction) rows(lock Lock, args []any) (rows []string, single bool) {
	if position := t.rules.position(lock.Table); position >= 0 && t.rules.Kinds[position].One {
		return []string{"/"}, true
	}
	for i, key := range t.schema.Keys[lock.Table] {
		values := []string{""}
		one, named, known := true, true, true
		for _, column := range key {
			parameter, ok := lock.By[column]
			switch {
			// The Space is the one of the transaction, whether the statement says so or not.
			case column == spaceColumn && (ok || len(key) > 1):
			case !ok:
				named = false
			case parameter.Number == 0 || parameter.Number > len(args):
				known = false
			default:
				var next []string
				for _, value := range parts(args[parameter.Number-1], parameter.List) {
					for _, before := range values {
						next = append(next, before+"/"+value)
					}
				}
				one = one && !parameter.List
				values = next
			}
		}
		if !named {
			continue
		}
		if i == 0 && known {
			return values, one || len(values) <= 1
		}
		if one {
			return nil, true
		}
	}
	return nil, lock.Single
}

// sorted reports whether the rows are locked in the order of the primary key; what is the same for all of them anyway
// may be left out.
func (t *Transaction) sorted(lock Lock) bool {
	keys := t.schema.Keys[lock.Table]
	if len(keys) == 0 {
		return false
	}
	fixed := func(column string) bool {
		parameter, ok := lock.By[column]
		return (ok && !parameter.List) || column == spaceColumn
	}
	open := slices.DeleteFunc(slices.Clone(keys[0]), fixed)
	order := slices.DeleteFunc(slices.Clone(lock.Order), fixed)
	return len(open) > 0 && len(order) >= len(open) && slices.Equal(order[:len(open)], open)
}

// parts returns the values of a parameter that is a list, or the one of any other.
func parts(arg any, list bool) []string {
	value := reflect.ValueOf(arg)
	if !list {
		return []string{plain(value)}
	}
	for value.Kind() == reflect.Pointer && !value.IsNil() {
		value = value.Elem()
	}
	if value.Kind() != reflect.Slice {
		return nil
	}
	all := make([]string, value.Len())
	for i := range all {
		all[i] = plain(value.Index(i))
	}
	return all
}

// plain writes a value so that text sorts as PostgreSQL sorts the values: bytes, which an ID is, as hexadecimal digits,
// numbers with leading zeros.
func plain(value reflect.Value) string {
	switch value.Kind() {
	case reflect.Pointer, reflect.Interface:
		if value.IsNil() {
			return "null"
		}
		return plain(value.Elem())
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return fmt.Sprintf("%020d", value.Int())
	case reflect.Array, reflect.Slice:
		if value.Type().Elem().Kind() == reflect.Uint8 {
			bytes := make([]byte, value.Len())
			reflect.Copy(reflect.ValueOf(bytes), value)
			return hex.EncodeToString(bytes)
		}
		all := make([]string, value.Len())
		for i := range all {
			all[i] = plain(value.Index(i))
		}
		return "[" + strings.Join(all, ",") + "]"
	case reflect.Invalid:
		return "null"
	default:
		return fmt.Sprint(value)
	}
}
