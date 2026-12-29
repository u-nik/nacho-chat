package commands

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

func fieldCode(t *testing.T, err error) string {
	t.Helper()
	var refusal *apierror.Error
	if !errors.As(err, &refusal) || len(refusal.Fields) != 1 || refusal.Fields[0].Field != "text" {
		t.Fatalf("error = %v, want one that blames the text", err)
	}
	return refusal.Fields[0].Code
}

func TestTheInputIsSplitIntoNameAndArguments(t *testing.T) {
	for text, want := range map[string][2]string{
		"/me waves":             {"me", "waves"},
		"/ME   waves  twice  ":  {"me", "waves  twice"},
		"/topic":                {"topic", ""},
		"/topic\nline one\ntwo": {"topic", "line one\ntwo"},
		"/shrug\tno idea":       {"shrug", "no idea"},
		"//hello":               {"/hello", ""},
	} {
		name, args, err := parse("text", text)
		if err != nil || name != want[0] || args != want[1] {
			t.Errorf("parse(%q) = %q, %q, %v; want %q, %q", text, name, args, err, want[0], want[1])
		}
	}
	for text, want := range map[string]string{
		"":         apierror.FieldInvalid,
		"/":        apierror.FieldInvalid,
		"/ me":     apierror.FieldInvalid,
		"me":       apierror.FieldInvalid,
		" /me":     apierror.FieldInvalid,
		"/me\xff":  apierror.FieldInvalid,
		"/me \x00": apierror.FieldInvalid,
		"/me " + strings.Repeat("ü", MaxCommandLength): apierror.FieldTooLong,
	} {
		if _, _, err := parse("text", text); fieldCode(t, err) != want {
			t.Errorf("parse(%.20q) blames the text with %q, want %q", text, fieldCode(t, err), want)
		}
	}
	// The length counts characters, not bytes.
	if _, _, err := parse("text", "/me "+strings.Repeat("ü", MaxCommandLength-4)); err != nil {
		t.Errorf("a command of the longest length: %v", err)
	}
	// The input as typed is checked the same way, and what is wrong with it is said about that field.
	var refusal *apierror.Error
	if _, _, err := parse("plainText", "topic"); !errors.As(err, &refusal) || len(refusal.Fields) != 1 || refusal.Fields[0].Field != "plainText" {
		t.Errorf("a typed input without a slash: %v", err)
	}
}

func TestMembersAreNamedByTheirIdsAtTheStartOfTheArguments(t *testing.T) {
	ada, bob := uuid.New(), uuid.New()
	members, rest, err := named(mention(ada) + "  " + mention(bob) + " hello " + mention(ada))
	if err != nil || !slices.Equal(members, []uuid.UUID{ada, bob}) || rest != "hello "+mention(ada) {
		t.Errorf("named = %v, %q, %v", members, rest, err)
	}
	// Who lists people puts commas between them: the comma is no text of a message.
	members, rest, err = named(mention(ada) + ", " + mention(bob) + " ,hello")
	if err != nil || !slices.Equal(members, []uuid.UUID{ada, bob}) || rest != "hello" {
		t.Errorf("named with commas = %v, %q, %v", members, rest, err)
	}
	if members, _, err := named(mention(ada) + mention(bob)); err != nil || len(members) != 2 {
		t.Errorf("two members without a space between them = %v, %v", members, err)
	}
	if got, err := oneNamed(mention(ada)); err != nil || got != ada {
		t.Errorf("oneNamed = %v, %v", got, err)
	}
	// Several members would be several actions, of which some could fail after others took effect.
	if _, err := oneNamed(mention(ada) + " " + mention(bob)); fieldCode(t, err) != apierror.FieldInvalid {
		t.Error("two members were taken where one is meant")
	}
	if _, err := oneNamed(mention(ada) + " and more"); fieldCode(t, err) != apierror.FieldInvalid {
		t.Error("text after the member was taken")
	}
	for args, want := range map[string]string{
		"":           apierror.FieldRequired,
		"Ada":        apierror.FieldInvalid,
		"@Ada":       apierror.FieldInvalid,
		"<@channel>": apierror.FieldInvalid,
		"<@" + strings.ToUpper(ada.String()) + ">": apierror.FieldInvalid,
		"hello " + mention(ada):                    apierror.FieldInvalid,
		strings.Repeat(mention(ada), maxNamed+1):   apierror.FieldInvalid,
	} {
		if _, _, err := named(args); fieldCode(t, err) != want {
			t.Errorf("named(%.30q) blames the text with %q, want %q", args, fieldCode(t, err), want)
		}
	}
}

func TestEveryCommandReadsInEveryLanguage(t *testing.T) {
	seen := map[string]bool{}
	for _, known := range builtin {
		if seen[known.name] || known.name != strings.ToLower(known.name) || known.run == nil {
			t.Errorf("command %q is listed twice, not in lower case or does nothing", known.name)
		}
		seen[known.name] = true
		for _, language := range locale.Languages {
			usage, description := locale.In(language).Say(known.usage), locale.In(language).Say(known.description)
			if !strings.HasPrefix(usage+" ", "/"+known.name+" ") || strings.Contains(usage, "`") || description == "" {
				t.Errorf("/%s is called %q with the description %q in %q", known.name, usage, description, language)
			}
		}
		if found, ok := find(known.name); !ok || found.name != known.name {
			t.Errorf("/%s is not found by its name", known.name)
		}
	}
	// What a command takes decides what a client sends and what the server refuses: text that is stored
	// as typed carries no ids, and a command without arguments has a call that shows none.
	for _, known := range builtin {
		for _, language := range locale.Languages {
			usage := locale.In(language).Say(known.usage)
			if bare := usage == "/"+known.name; bare != (known.args == noArgs) {
				t.Errorf("/%s shows the call %q in %q but takes arguments of kind %d", known.name, usage, language, known.args)
			}
		}
	}
	for name, want := range map[string]argKind{"topic": plainArgs, "rename": plainArgs, "me": mentionArgs, "invite": mentionArgs, "leave": noArgs} {
		if found, _ := find(name); found.args != want {
			t.Errorf("/%s takes arguments of kind %d, want %d", name, found.args, want)
		}
	}
	// Markdown would eat the arm and lean the face without the escapes.
	if shrug != `¯\\\_(ツ)\_/¯` {
		t.Errorf("shrug = %s", shrug)
	}
	if got := whoText(locale.German, "<@a>", 3); got != "In dieser Konversation: <@a> und 3 weitere" {
		t.Errorf("who = %q", got)
	}
	if got := whoText(locale.English, "<@a>", 0); got != "In this conversation: <@a>" {
		t.Errorf("who = %q", got)
	}
}

func TestAUsageWithBackticksStaysOneCodeSpan(t *testing.T) {
	for usage, want := range map[string]string{
		"/deploy [service]":       "`/deploy [service]`",
		"/deploy `--dry-run`":     "`` /deploy `--dry-run` ``",
		"/run ``code`` and ` one": "``` /run ``code`` and ` one ```",
	} {
		if got := codeSpan(usage); got != want {
			t.Errorf("codeSpan(%q) = %q, want %q", usage, got, want)
		}
	}
}
