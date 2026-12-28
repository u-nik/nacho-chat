package locale

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
)

// The part of ICU MessageFormat that the texts are written in (docs/specification.md 5.12): placeholders, number,
// plural with exact values, selectordinal and select, one inside the other. The generator of the web client
// (apps/web/scripts/messages.ts) knows the same; testdata/messages.json has the examples both are held to.

type elementKind int

const (
	literal elementKind = iota
	// placeholder shows an argument as it is, or as the language writes it if it is a number.
	placeholder
	number
	// count is the number of the plural around it (#).
	count
	plural
	ordinal
	choice
)

// element is a piece of a message.
type element struct {
	kind elementKind
	// text is what a literal says, and the name of the argument for everything else.
	text string
	// cases are those of a plural, an ordinal or a choice; there always is one named other.
	cases map[string][]element
}

type messageParser struct{ rest string }

// parse reads a message.
func parse(text string) ([]element, error) {
	p := messageParser{rest: text}
	return p.message(false, false)
}

// message reads up to the end of the text or, inside of a case, up to its closing brace. Directly inside the case of a
// plural, # is the number.
func (p *messageParser) message(inCase, inPlural bool) ([]element, error) {
	var elements []element
	var said strings.Builder
	end := func() {
		if said.Len() > 0 {
			elements = append(elements, element{kind: literal, text: said.String()})
			said.Reset()
		}
	}
	for p.rest != "" {
		switch next := p.rest[0]; {
		case next == '\'':
			said.WriteString(p.quoted(inPlural))
		case next == '{':
			end()
			one, err := p.argument()
			if err != nil {
				return nil, err
			}
			elements = append(elements, one)
		case next == '}' && inCase:
			end()
			return elements, nil
		case next == '#' && inPlural:
			end()
			elements = append(elements, element{kind: count})
			p.rest = p.rest[1:]
		default:
			said.WriteByte(next)
			p.rest = p.rest[1:]
		}
	}
	end()
	return elements, nil
}

// quoted reads from an apostrophe on. Two of them are one; one right before a character with a meaning quotes that and
// everything up to the next one; any other is what it looks like.
func (p *messageParser) quoted(inPlural bool) string {
	p.rest = p.rest[1:]
	switch {
	case p.take("'"):
		return "'"
	case p.rest == "" || !strings.ContainsRune("{}<>", rune(p.rest[0])) && (p.rest[0] != '#' || !inPlural):
		return "'"
	}
	var said strings.Builder
	for {
		before, after, closed := strings.Cut(p.rest, "'")
		said.WriteString(before)
		p.rest = after
		if !closed || !p.take("'") {
			return said.String()
		}
		said.WriteByte('\'')
	}
}

// argument reads what stands in braces.
func (p *messageParser) argument() (element, error) {
	p.rest = p.rest[1:]
	name := p.word()
	if name == "" {
		return element{}, errors.New("a placeholder has no name")
	}
	if p.take("}") {
		return element{kind: placeholder, text: name}, nil
	}
	if !p.take(",") {
		return element{}, fmt.Errorf("the placeholder {%s} does not end", name)
	}
	var kind elementKind
	switch format := p.word(); format {
	case "number":
		if !p.take("}") {
			return element{}, fmt.Errorf("{%s} has a style, or does not end", name)
		}
		return element{kind: number, text: name}, nil
	case "plural":
		kind = plural
	case "selectordinal":
		kind = ordinal
	case "select":
		kind = choice
	default:
		return element{}, fmt.Errorf("{%s} has the format %q, which nobody needed yet", name, format)
	}
	if !p.take(",") {
		return element{}, fmt.Errorf("{%s} has no cases", name)
	}
	cases, err := p.cases(name, kind != choice)
	if err != nil {
		return element{}, err
	}
	if !p.take("}") {
		return element{}, fmt.Errorf("the placeholder {%s} does not end", name)
	}
	return element{kind: kind, text: name, cases: cases}, nil
}

// cases reads the cases of an argument, each a name and a message in braces.
func (p *messageParser) cases(argument string, inPlural bool) (map[string][]element, error) {
	cases := map[string][]element{}
	for {
		p.space()
		exact := inPlural && p.take("=")
		if exact && strings.TrimLeft(p.rest, "0123456789") == p.rest {
			return nil, fmt.Errorf("{%s} has a case \"=\" without a number", argument)
		}
		name := p.word()
		if name == "" {
			break
		}
		if exact {
			if strings.Trim(name, "0123456789") != "" {
				return nil, fmt.Errorf("{%s} has the case \"=%s\", which is no number", argument, name)
			}
			name = "=" + name
		}
		if _, twice := cases[name]; twice {
			return nil, fmt.Errorf("{%s} has the case %q twice", argument, name)
		}
		if !p.take("{") {
			return nil, fmt.Errorf("the case %q of {%s} has no message", name, argument)
		}
		message, err := p.message(true, inPlural)
		if err != nil {
			return nil, err
		}
		if !p.take("}") {
			return nil, fmt.Errorf("the case %q of {%s} does not end", name, argument)
		}
		cases[name] = message
	}
	if _, ok := cases["other"]; !ok {
		return nil, fmt.Errorf("{%s} lacks the case \"other\"", argument)
	}
	return cases, nil
}

// word reads a name, with the space around it.
func (p *messageParser) word() string {
	p.space()
	end := strings.IndexFunc(p.rest, func(r rune) bool { return r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	if end < 0 {
		end = len(p.rest)
	}
	word := p.rest[:end]
	p.rest = p.rest[end:]
	p.space()
	return word
}

func (p *messageParser) space() {
	p.rest = strings.TrimLeftFunc(p.rest, func(r rune) bool { return unicode.Is(unicode.Pattern_White_Space, r) })
}

func (p *messageParser) take(next string) bool {
	rest, ok := strings.CutPrefix(p.rest, next)
	p.rest = rest
	return ok
}
