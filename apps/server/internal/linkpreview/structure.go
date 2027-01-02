package linkpreview

import (
	"regexp"
	"strings"
)

// The headings, tables and formulas of a message, as the client reads them (docs/specification.md 3.7,
// apps/web/src/lib/markdown-structure.ts).

// A table with more columns or rows is text, the header not counted, and so is one that would bring the tables of a
// message above maxTableCells. The client has the same numbers in src/constants/chat.ts.
const (
	maxTableColumns = 20
	maxTableRows    = 100
	maxTableCells   = maxTableColumns * (maxTableRows + 1)
	// maxReadings is how often a text is read with tables; whatever is too large after that, it is read without.
	maxReadings = 3
)

// formulaSign stands on both sides of a formula, no more and no fewer of it.
const formulaSign = "$$"

var (
	formulaFence = regexp.MustCompile(`^ {0,3}\$\$ *$`)
	headingMark  = regexp.MustCompile(`^ {0,3}#{1,6} +`)
	headingEnd   = regexp.MustCompile(` +#+ *$`)
	// delimiters is the row below the header of a table: a cell of dashes per column, with a colon where it aligns.
	delimiters    = regexp.MustCompile(`^ {0,3}(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$`)
	delimiterCell = regexp.MustCompile(`-+`)
)

// table is where a table stands, by the numbers of its first and last line.
type table struct {
	first, last, columns int
}

// refusedTables returns the tables that are text.
func refusedTables(tables []table) []table {
	var refused []table
	cells := 0
	for _, one := range tables {
		// The row below the header is none.
		rows := one.last - one.first
		if one.columns <= maxTableColumns && rows-1 <= maxTableRows && cells+one.columns*rows <= maxTableCells {
			cells += one.columns * rows
			continue
		}
		refused = append(refused, one)
	}
	return refused
}

// headingText returns the text of a heading, empty for any other line. Signs alone are none.
func headingText(line string) string {
	mark := headingMark.FindString(line)
	if mark == "" || strings.Trim(line[len(mark):], "# ") == "" {
		return ""
	}
	return strings.TrimSpace(headingEnd.ReplaceAllString(line[len(mark):], ""))
}

// tableColumns returns how many columns the table has that begins with the two lines, 0 if none does.
func tableColumns(header, below string) int {
	if indentation(header) >= 4 || !delimiters.MatchString(below) || !strings.ContainsAny(below, "|:") {
		return 0
	}
	if marker := listMarker.FindStringSubmatch(below); marker != nil && interrupts(marker, below) {
		// `- | -` is an item of a list.
		return 0
	}
	columns := len(delimiterCell.FindAllString(below, -1))
	if len(splitCells(header)) != columns {
		return 0
	}
	return columns
}

// splitCells returns the cells of a row. A pipe after a backslash is text, also in code.
func splitCells(line string) []string {
	var cells []string
	from := 0
	for i := 0; i < len(line); i++ {
		switch {
		case line[i] == '\\' && i+1 < len(line) && (line[i+1] == '\\' || line[i+1] == '|'):
			i++
		case line[i] == '|':
			cells = append(cells, line[from:i])
			from = i + 1
		}
	}
	cells = append(cells, line[from:])
	// What stands before the first and behind the last pipe of a row is no cell.
	if blank(cells[len(cells)-1]) {
		cells = cells[:len(cells)-1]
	}
	if len(cells) > 0 && blank(cells[0]) {
		cells = cells[1:]
	}
	return cells
}

// cellsOf returns the cells of a row that the client shows: no more than the header has.
func cellsOf(line string, columns int) []string {
	cells := splitCells(line)
	cells = cells[:min(len(cells), columns)]
	for i, cell := range cells {
		cells[i] = strings.Trim(cell, " ")
	}
	return cells
}

// Unstructured returns a text as it reads in one line: the text of a heading without its signs, and the cells of a table
// one after the other. Everything else stays as it was typed.
func Unstructured(text string, formulas bool) string {
	read := structure(text, formulas)
	if len(read.plain) == 0 {
		return text
	}
	lines := strings.Split(text, "\n")
	for number, plain := range read.plain {
		lines[number] = plain
	}
	return strings.Join(lines, "\n")
}
