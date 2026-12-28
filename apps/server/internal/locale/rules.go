package locale

import (
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"

	forms "golang.org/x/text/feature/plural"
	"golang.org/x/text/language"
	"golang.org/x/text/message"
	digits "golang.org/x/text/number"
)

// rules are how a language writes numbers and which plural forms it has, from golang.org/x/text. That holds an older
// state of the CLDR than browsers do; what the difference concerns in numbers a text can name is made up for here.
type rules struct {
	tag     language.Tag
	printer *message.Printer
}

func rulesOf(tag language.Tag) *rules {
	return &rules{tag: tag, printer: message.NewPrinter(tag)}
}

var (
	// wholeThousands are the languages that separate thousands only from 10,000 on.
	wholeThousands = []string{"be", "bg", "es", "et", "hu", "it", "ka", "lv", "pl", "pt-PT", "sl", "sq"}
	// millions are those with a form of its own for whole millions ("1 000 000 de messages").
	millions = []string{"ca", "es", "fr", "it", "pt"}
	// formNames are the names of the plural forms in a message.
	formNames = map[forms.Form]string{
		forms.Zero: "zero", forms.One: "one", forms.Two: "two", forms.Few: "few", forms.Many: "many", forms.Other: "other",
	}
)

func (r *rules) number(n int64) string {
	if n > -10_000 && n < 10_000 && slices.Contains(wholeThousands, r.tag.String()) {
		return strconv.FormatInt(n, 10)
	}
	return r.printer.Sprint(digits.Decimal(n))
}

// form is the plural form of a number, or of its place in a row.
func (r *rules) form(kind elementKind, n int64) string {
	n = max(n, -n)
	if kind == ordinal {
		return formNames[forms.Ordinal.MatchPlural(r.tag, int(n), 0, 0, 0, 0)]
	}
	if base, _ := r.tag.Base(); n > 0 && n%1_000_000 == 0 && slices.Contains(millions, base.String()) {
		return "many"
	}
	return formNames[forms.Cardinal.MatchPlural(r.tag, int(n), 0, 0, 0, 0)]
}

// write puts a message together. counted is the number that # stands for.
func (r *rules) write(out *strings.Builder, elements []element, args map[string]any, counted int64) {
	for _, one := range elements {
		value := args[one.text]
		n, isNumber := asNumber(value)
		switch one.kind {
		case literal:
			out.WriteString(one.text)
		case count:
			out.WriteString(r.number(counted))
		case placeholder, number:
			if isNumber {
				out.WriteString(r.number(n))
			} else {
				fmt.Fprint(out, value)
			}
		case plural, ordinal:
			chosen, ok := one.cases["="+strconv.FormatInt(n, 10)]
			if !ok {
				chosen, ok = one.cases[r.form(one.kind, n)]
			}
			if !ok {
				chosen = one.cases["other"]
			}
			r.write(out, chosen, args, n)
		case choice:
			chosen, ok := one.cases[asCase(value)]
			if !ok {
				chosen = one.cases["other"]
			}
			r.write(out, chosen, args, counted)
		}
	}
}

// asNumber takes whole numbers of every type; no message has others.
func asNumber(value any) (int64, bool) {
	switch n := reflect.ValueOf(value); {
	case n.CanInt():
		return n.Int(), true
	case n.CanUint():
		return int64(n.Uint()), true
	}
	return 0, false
}

// asCase is the case a value selects: a text the one of its name, true the one named yes.
func asCase(value any) string {
	switch v := value.(type) {
	case bool:
		if v {
			return "yes"
		}
	case string:
		return v
	}
	return "other"
}
