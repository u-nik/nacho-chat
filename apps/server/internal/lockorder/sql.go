package lockorder

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// Strength is how a statement locks a row, from the weakest to the strongest (PostgreSQL, "Row-Level Locks").
type Strength int

const (
	KeyShare Strength = iota + 1
	Share
	NoKeyUpdate
	Update
)

func (s Strength) String() string {
	switch s {
	case KeyShare:
		return "for key share"
	case Share:
		return "for share"
	case NoKeyUpdate:
		return "for no key update"
	default:
		return "for update"
	}
}

// Parameter is a parameter of a statement that a column has to equal: one value, or a list of them.
type Parameter struct {
	Number int
	List   bool
}

// Lock is what one part of a statement locks: rows of one table.
type Lock struct {
	Table    string
	Strength Strength
	// Write is an update or a delete; otherwise a clause such as for update asks for the lock.
	Write bool
	// Skips is a lock that waits for nobody: skip locked and nowait.
	Skips bool
	// Creates is an insert: nobody else sees the row yet, so it is the transaction's own and nobody waits for it.
	Creates bool
	// Conflict are the columns by which an insert finds another row in its way and does nothing.
	Conflict []string
	// Single is a row the statement brings along itself, in the values of an insert that updates it if it exists.
	Single bool
	// By are the columns that have to equal a parameter, or a value the whole statement shares.
	By map[string]Parameter
	// Order are the columns of the table that the rows are sorted by before they are locked.
	Order []string
}

// Advisory is the kind of the advisory locks of a transaction. They are no rows, but whoever waits for one waits as for a
// row.
const Advisory = "advisory locks"

// token is a word, a number, a sign or a group in parentheses, in lower case; a string is a token of its own, without
// its text.
type token struct {
	text  string
	group []token
}

func (t token) is(text string) bool { return t.group == nil && t.text == text }

// Locks reads the locks out of a statement, in the order in which PostgreSQL takes them as far as the text tells: what
// a part in parentheses locks comes before what the statement around it does. bodies are the functions of the schema
// by name, which lock rows as well. What a statement locks without saying so is not in it: the row a foreign key
// refers to, and what goes with a deleted row.
//
// It reads the SQL of this repository and of its libraries, not all that PostgreSQL knows.
func Locks(sql string, bodies map[string]string) ([]Lock, error) {
	tokens, err := scan(sql)
	if err != nil {
		return nil, err
	}
	reader := reader{bodies: bodies, tables: map[string]bool{}}
	return reader.statements(tokens)
}

type reader struct {
	bodies map[string]string
	// tables are names that stand for a part of the statement, not for a table (with … as).
	tables map[string]bool
}

func (r reader) statements(tokens []token) ([]Lock, error) {
	var locks []Lock
	for len(tokens) > 0 {
		end := slices.IndexFunc(tokens, func(t token) bool { return t.is(";") })
		statement := tokens
		tokens = nil
		if end >= 0 {
			statement, tokens = statement[:end], statement[end+1:]
		}
		found, err := r.part(statement)
		if err != nil {
			return nil, err
		}
		locks = append(locks, found...)
	}
	return locks, nil
}

// part reads one level of a statement: the statement itself, or what stands in a pair of parentheses.
func (r reader) part(tokens []token) ([]Lock, error) {
	inner := reader{bodies: r.bodies, tables: map[string]bool{}}
	for name := range r.tables {
		inner.tables[name] = true
	}
	for i := range tokens {
		// with name [(columns)] as [[not] materialized] ( … )
		if i > 0 && tokens[i].is("as") && (tokens[0].is("with")) {
			named := i - 1
			if tokens[named].group != nil && named > 0 {
				named--
			}
			next := i + 1
			for next < len(tokens) && (tokens[next].is("not") || tokens[next].is("materialized")) {
				next++
			}
			if next < len(tokens) && tokens[next].group != nil && named > 0 && (tokens[named-1].is("with") || tokens[named-1].is(",") || tokens[named-1].is("recursive")) {
				inner.tables[tokens[named].text] = true
			}
		}
	}
	var locks []Lock
	for i, t := range tokens {
		if t.group == nil {
			continue
		}
		if i > 0 && tokens[i-1].is("pg_advisory_xact_lock") {
			locks = append(locks, Lock{Table: Advisory, Strength: Update, Single: true})
		}
		if i > 0 && tokens[i-1].group == nil {
			if body, ok := r.bodies[tokens[i-1].text]; ok {
				found, err := Locks(body, r.bodies)
				if err != nil {
					return nil, fmt.Errorf("%s: %w", tokens[i-1].text, err)
				}
				// The parameters in there are the function's own.
				for j := range found {
					found[j].By = nil
				}
				locks = append(locks, found...)
			}
		}
		found, err := inner.statements(t.group)
		if err != nil {
			return nil, err
		}
		locks = append(locks, found...)
	}
	own, err := inner.own(tokens)
	if err != nil {
		return nil, err
	}
	return append(locks, own...), nil
}

var clauseEnds = []string{"where", "group", "order", "limit", "offset", "fetch", "for", "having", "window", "union", "returning", "on", "set"}

// own returns what this level locks itself.
func (r reader) own(tokens []token) ([]Lock, error) {
	verb := slices.IndexFunc(tokens, func(t token) bool {
		return t.is("select") || t.is("insert") || t.is("update") || t.is("delete")
	})
	if verb < 0 {
		return nil, nil
	}
	rest := tokens[verb+1:]
	switch tokens[verb].text {
	case "update":
		table, alias, rest, err := target(rest)
		if err != nil {
			return nil, err
		}
		return []Lock{{Table: table, Strength: NoKeyUpdate, Write: true, By: equalities(rest, alias)}}, nil
	case "delete":
		if len(rest) == 0 || !rest[0].is("from") {
			return nil, fmt.Errorf("delete without from")
		}
		table, alias, rest, err := target(rest[1:])
		if err != nil {
			return nil, err
		}
		return []Lock{{Table: table, Strength: Update, Write: true, By: equalities(rest, alias)}}, nil
	case "insert":
		if len(rest) == 0 || !rest[0].is("into") {
			return nil, fmt.Errorf("insert without into")
		}
		table, _, rest, err := target(rest[1:])
		if err != nil {
			return nil, err
		}
		var locks []Lock
		var by map[string]Parameter
		var sorted []string
		values := slices.IndexFunc(rest, func(t token) bool { return t.is("values") })
		if values < 0 {
			// insert into … select …: the select may lock what it reads.
			if from := slices.IndexFunc(rest, func(t token) bool { return t.is("select") }); from >= 0 {
				if locks, err = r.own(rest[from:]); err != nil {
					return nil, err
				}
				by, sorted = r.filled(rest, rest[from+1:])
			}
		}
		// Where a row may be there already (on conflict), it may be another transaction's.
		conflict := slices.IndexFunc(rest, func(t token) bool { return t.is("conflict") })
		if values >= 0 && values+1 < len(rest) {
			lock := Lock{Table: table, Strength: Update, Creates: true, Single: true, By: given(rest, rest[values+1].group)}
			if conflict >= 0 && conflict+1 < len(rest) && slices.ContainsFunc(rest, func(t token) bool { return t.is("nothing") }) {
				lock.Conflict = names(rest[conflict+1].group)
			}
			if conflict < 0 || len(lock.Conflict) > 0 {
				locks = append(locks, lock)
			}
		}
		for i := range rest {
			if rest[i].is("do") && i+1 < len(rest) && rest[i+1].is("update") {
				lock := Lock{Table: table, Strength: NoKeyUpdate, Write: true, By: by, Order: sorted}
				lock.Single = values >= 0 && values+2 < len(rest) && !rest[values+2].is(",")
				if lock.Single {
					lock.By = given(rest, rest[values+1].group)
				}
				// The row that is there has the values of the statement only in the columns of the conflict.
				same := map[string]Parameter{}
				if conflict+1 < len(rest) {
					for _, column := range split(rest[conflict+1].group) {
						if len(column) != 1 {
							continue
						}
						if p, ok := lock.By[column[0].text]; ok {
							same[column[0].text] = p
						}
					}
				}
				lock.By = same
				locks = append(locks, lock)
			}
		}
		return locks, nil
	default:
		return r.selected(rest)
	}
}

// filled returns the columns an insert fills from a select with a value that is the same for all its rows, and those
// that the select sorts by.
func (r reader) filled(rest, selected []token) (map[string]Parameter, []string) {
	by := map[string]Parameter{}
	from := slices.IndexFunc(selected, func(t token) bool { return t.is("from") })
	if len(rest) == 0 || rest[0].group == nil || from < 0 {
		return by, nil
	}
	if len(selected) > 0 && selected[0].is("distinct") {
		selected, from = selected[1:], from-1
	}
	columns, items := split(rest[0].group), split(selected[:from])
	_, aliases := r.from(selected)
	var sorted []string
	for i := range min(len(columns), len(items)) {
		if len(columns[i]) != 1 {
			return by, nil
		}
		if p, ok := value(items[i]); ok {
			by[columns[i][0].text] = p
			continue
		}
		for _, alias := range aliases {
			if column, ok := columnOf(items[i], alias); ok {
				if p, ok := equalities(selected, alias)[column]; ok {
					by[columns[i][0].text] = p
				}
			}
		}
	}
	for _, by := range sorting(selected) {
		at := slices.IndexFunc(items, func(item []token) bool {
			return slices.EqualFunc(item, by, func(a, b token) bool { return a.group == nil && b.group == nil && a.text == b.text })
		})
		if at < 0 || at >= len(columns) {
			break
		}
		sorted = append(sorted, columns[at][0].text)
	}
	return by, sorted
}

// given returns the columns an insert fills from parameters; the groups are its columns and its values.
func given(rest, values []token) map[string]Parameter {
	by := map[string]Parameter{}
	if len(rest) == 0 || rest[0].group == nil {
		return by
	}
	columns, items := split(rest[0].group), split(values)
	for i := range min(len(columns), len(items)) {
		if len(columns[i]) == 1 && len(items[i]) > 0 {
			if number, ok := parameter(items[i][0]); ok && (len(items[i]) == 1 || items[i][1].is("::")) {
				by[columns[i][0].text] = Parameter{Number: number}
			}
		}
	}
	return by
}

// names returns the words in a group and in the groups within.
func names(group []token) []string {
	var all []string
	for _, t := range group {
		if t.group == nil && word(t.text) {
			all = append(all, t.text)
		}
		all = append(all, names(t.group)...)
	}
	return all
}

func split(tokens []token) [][]token {
	var items [][]token
	start := 0
	for i := range tokens {
		if tokens[i].is(",") {
			items = append(items, tokens[start:i])
			start = i + 1
		}
	}
	return append(items, tokens[start:])
}

// target reads the table an update, a delete or an insert names, and the name it goes by in the rest.
func target(tokens []token) (table, alias string, rest []token, err error) {
	if len(tokens) > 0 && tokens[0].is("only") {
		tokens = tokens[1:]
	}
	if len(tokens) == 0 || tokens[0].group != nil || !word(tokens[0].text) {
		return "", "", nil, fmt.Errorf("no table after update, delete or insert")
	}
	table, rest = tokens[0].text, tokens[1:]
	if len(rest) > 1 && rest[0].is(".") {
		table, rest = rest[1].text, rest[2:]
	}
	alias, rest = named(table, rest)
	return table, alias, rest, nil
}

// named returns the name a table goes by, which may follow it.
func named(table string, rest []token) (string, []token) {
	if len(rest) > 1 && rest[0].is("as") {
		return rest[1].text, rest[2:]
	}
	if len(rest) > 0 && rest[0].group == nil && word(rest[0].text) && !slices.Contains(reserved, rest[0].text) {
		return rest[0].text, rest[1:]
	}
	return table, rest
}

var reserved = append([]string{"join", "left", "right", "inner", "full", "cross", "natural", "using", "values", "select", "from", "default", "overriding"}, clauseEnds...)

// selected returns what the locking clauses of a select lock.
func (r reader) selected(tokens []token) ([]Lock, error) {
	type clause struct {
		strength Strength
		of       []string
		skips    bool
	}
	var clauses []clause
	for i := 0; i < len(tokens); i++ {
		if !tokens[i].is("for") {
			continue
		}
		var c clause
		words := 0
		for _, form := range []struct {
			strength Strength
			words    []string
		}{{Update, []string{"update"}}, {NoKeyUpdate, []string{"no", "key", "update"}}, {Share, []string{"share"}}, {KeyShare, []string{"key", "share"}}} {
			if follows(tokens[i+1:], form.words) {
				c.strength, words = form.strength, len(form.words)
			}
		}
		if words == 0 {
			continue
		}
		i += words
		if i+1 < len(tokens) && tokens[i+1].is("of") {
			i++
			for i+1 < len(tokens) && tokens[i+1].group == nil && word(tokens[i+1].text) {
				c.of = append(c.of, tokens[i+1].text)
				i++
				if i+1 >= len(tokens) || !tokens[i+1].is(",") {
					break
				}
				i++
			}
		}
		if follows(tokens[i+1:], []string{"skip", "locked"}) || follows(tokens[i+1:], []string{"nowait"}) {
			c.skips = true
		}
		clauses = append(clauses, c)
	}
	if len(clauses) == 0 {
		return nil, nil
	}
	tables, aliases := r.from(tokens)
	var locks []Lock
	for _, c := range clauses {
		of := c.of
		if len(of) == 0 {
			of = aliases
		}
		for _, alias := range of {
			table, ok := tables[alias]
			if !ok {
				return nil, fmt.Errorf("locks %q, which its from does not name", alias)
			}
			if table == "" {
				continue
			}
			only := ""
			if len(aliases) == 1 {
				only = alias
			}
			locks = append(locks, Lock{
				Table: table, Strength: c.strength, Skips: c.skips, By: equalities(tokens, alias), Order: order(tokens, alias, only),
			})
		}
	}
	return locks, nil
}

func follows(tokens []token, words []string) bool {
	if len(tokens) < len(words) {
		return false
	}
	for i, w := range words {
		if !tokens[i].is(w) {
			return false
		}
	}
	return true
}

// from returns the tables a select reads by the name they go by, and these names in order. What is no table, such as
// a part of the statement or a function, has no table.
func (r reader) from(tokens []token) (map[string]string, []string) {
	tables := map[string]string{}
	var aliases []string
	start := -1
	for i := range tokens {
		if tokens[i].is("from") && (i == 0 || !tokens[i-1].is("distinct")) {
			start = i + 1
			break
		}
	}
	if start < 0 {
		return tables, nil
	}
	expected := true
	for i := start; i < len(tokens); i++ {
		t := tokens[i]
		if t.group == nil && t.text != "on" && slices.Contains(clauseEnds, t.text) {
			break
		}
		if t.is(",") || t.is("join") {
			expected = true
			continue
		}
		if !expected || t.is("lateral") || t.is("only") {
			continue
		}
		expected = false
		table := ""
		rest := tokens[i+1:]
		if t.group == nil {
			table = t.text
			if len(rest) > 1 && rest[0].is(".") {
				table, rest = rest[1].text, rest[2:]
				i += 2
			}
			if len(rest) > 0 && rest[0].group != nil {
				table, rest = "", rest[1:]
				i++
			}
			if r.tables[table] {
				table = ""
			}
		}
		alias, after := named(t.text, rest)
		i += len(rest) - len(after)
		tables[alias] = table
		aliases = append(aliases, alias)
	}
	return tables, aliases
}

// equalities returns the columns of a table that have to equal a parameter. Only conditions that all have to hold
// count: one behind an or, or in parentheses, narrows nothing for sure.
func equalities(tokens []token, alias string) map[string]Parameter {
	start := slices.IndexFunc(tokens, func(t token) bool { return t.is("where") })
	by := map[string]Parameter{}
	if start < 0 {
		return by
	}
	conditions := tokens[start+1:]
	for i := range conditions {
		if conditions[i].group == nil && slices.Contains([]string{"group", "order", "limit", "for", "returning", "union"}, conditions[i].text) {
			conditions = conditions[:i]
			break
		}
	}
	if slices.ContainsFunc(conditions, func(t token) bool { return t.is("or") }) {
		return by
	}
	for start := 0; start < len(conditions); {
		end := start
		for end < len(conditions) && !conditions[end].is("and") {
			end++
		}
		condition := conditions[start:end]
		start = end + 1
		equal := slices.IndexFunc(condition, func(t token) bool { return t.is("=") })
		if equal < 0 {
			continue
		}
		for _, sides := range [][2][]token{{condition[:equal], condition[equal+1:]}, {condition[equal+1:], condition[:equal]}} {
			column, ok := columnOf(sides[0], alias)
			if !ok {
				continue
			}
			if p, ok := value(sides[1]); ok {
				by[column] = p
			}
		}
	}
	return by
}

// columnOf returns the column that stands alone on a side of a condition. Without a table before it, it belongs to
// the table that is locked: sqlc refuses a name that fits two.
func columnOf(side []token, alias string) (string, bool) {
	if len(side) == 3 && side[1].is(".") && side[0].is(alias) {
		return side[2].text, true
	}
	if len(side) == 1 && side[0].group == nil && word(side[0].text) {
		return side[0].text, true
	}
	return "", false
}

// value reads the other side of a condition: $1, $1::uuid, any ($1::uuid[]) or the Space the transaction is bound to.
func value(side []token) (Parameter, bool) {
	if len(side) == 0 {
		return Parameter{}, false
	}
	if number, ok := parameter(side[0]); ok && (len(side) == 1 || side[1].is("::")) {
		return Parameter{Number: number}, true
	}
	if len(side) == 2 && side[0].is("any") && len(side[1].group) > 0 {
		if number, ok := parameter(side[1].group[0]); ok && (len(side[1].group) == 1 || side[1].group[1].is("::")) {
			return Parameter{Number: number, List: true}, true
		}
	}
	return Parameter{}, len(side) == 2 && side[0].is("nacho_space") && side[1].group != nil
}

func parameter(t token) (int, bool) {
	digits, ok := strings.CutPrefix(t.text, "$")
	if !ok || t.group != nil {
		return 0, false
	}
	number, err := strconv.Atoi(digits)
	return number, err == nil
}

// order returns the columns of a table that a select sorts by, up to the first that is something else. only is the
// name of the table when it is the only one: its columns then need no name before them.
func order(tokens []token, alias, only string) []string {
	var columns []string
	for _, item := range sorting(tokens) {
		switch {
		case len(item) == 3 && item[0].is(alias) && item[1].is("."):
			columns = append(columns, item[2].text)
		case len(item) == 1 && item[0].group == nil && only != "":
			columns = append(columns, item[0].text)
		default:
			return columns
		}
	}
	return columns
}

// sorting returns what a select sorts by.
func sorting(tokens []token) [][]token {
	start := slices.IndexFunc(tokens, func(t token) bool { return t.is("order") })
	if start < 0 || start+1 >= len(tokens) || !tokens[start+1].is("by") {
		return nil
	}
	end := start + 2
	for end < len(tokens) && (tokens[end].group != nil || !slices.Contains([]string{"limit", "for", "offset", "fetch", "on", "returning"}, tokens[end].text)) {
		end++
	}
	return split(tokens[start+2 : end])
}

func word(text string) bool {
	return text != "" && (text[0] == '_' || (text[0] >= 'a' && text[0] <= 'z'))
}

func scan(sql string) ([]token, error) {
	type level struct{ tokens []token }
	levels := []level{{}}
	add := func(t token) { levels[len(levels)-1].tokens = append(levels[len(levels)-1].tokens, t) }
	letter := func(c byte) bool {
		return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c >= 0x80
	}
	for i := 0; i < len(sql); {
		c := sql[i]
		switch {
		case c == ' ' || c == '\n' || c == '\t' || c == '\r':
			i++
		case strings.HasPrefix(sql[i:], "--"):
			end := strings.IndexByte(sql[i:], '\n')
			if end < 0 {
				end = len(sql) - i
			}
			i += end
		case strings.HasPrefix(sql[i:], "/*"):
			end := strings.Index(sql[i:], "*/")
			if end < 0 {
				return nil, fmt.Errorf("a comment does not end")
			}
			i += end + 2
		case c == '\'' || c == '"':
			end := i + 1
			for end < len(sql) && (sql[end] != c || (end+1 < len(sql) && sql[end+1] == c)) {
				if sql[end] == c {
					end++
				}
				end++
			}
			if end >= len(sql) {
				return nil, fmt.Errorf("a string does not end")
			}
			if c == '"' {
				add(token{text: sql[i+1 : end]})
			} else {
				add(token{text: "'"})
			}
			i = end + 1
		case c == '(':
			levels = append(levels, level{tokens: []token{}})
			i++
		case c == ')':
			if len(levels) == 1 {
				return nil, fmt.Errorf("a parenthesis closes nothing")
			}
			group := levels[len(levels)-1].tokens
			levels = levels[:len(levels)-1]
			add(token{group: group})
			i++
		case c == '$' || letter(c):
			end := i + 1
			for end < len(sql) && letter(sql[end]) {
				end++
			}
			add(token{text: strings.ToLower(sql[i:end])})
			i = end
		case strings.HasPrefix(sql[i:], "::"):
			add(token{text: "::"})
			i += 2
		default:
			// Signs of several characters only have to differ from =.
			end := i + 1
			for end < len(sql) && strings.IndexByte("<>=!|&@#?-", c) >= 0 && strings.IndexByte("<>=!|&@#?", sql[end]) >= 0 {
				end++
			}
			add(token{text: sql[i:end]})
			i = end
		}
	}
	if len(levels) != 1 {
		return nil, fmt.Errorf("a parenthesis does not close")
	}
	return levels[0].tokens, nil
}
