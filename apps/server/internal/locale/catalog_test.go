package locale

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	forms "golang.org/x/text/feature/plural"
	"golang.org/x/text/language"
)

// complete are the languages written along with the source. Every other one may lack a text.
var complete = []string{German}

// The files as they are. A pull request with a translation carries nothing but its file, and this is what looks at it.
func TestTheTextsAreValid(t *testing.T) {
	for _, problem := range problemsOf(filesOnDisk(t)) {
		t.Error(problem)
	}
}

// The web client's generator is held to the same examples (apps/web/tests/unit/texts.test.mjs), so that a translation tool
// needs one set of rules.
func TestTheExamplesOfTheFormat(t *testing.T) {
	encoded, err := os.ReadFile("testdata/messages.json")
	if err != nil {
		t.Fatal(err)
	}
	type example struct {
		Name     string                     `json:"name"`
		Files    map[string]json.RawMessage `json:"files"`
		Says     [][4]any                   `json:"says"`
		Problems []string                   `json:"problems"`
	}
	var examples struct{ Shown, Refused []example }
	if err := json.Unmarshal(encoded, &examples); err != nil {
		t.Fatal(err)
	}
	if len(examples.Shown) == 0 || len(examples.Refused) == 0 {
		t.Fatal("no examples")
	}
	for _, one := range slices.Concat(examples.Shown, examples.Refused) {
		if _, ok := one.Files[German]; !ok {
			// German is complete, so an example about another language says the same in both.
			one.Files[German] = one.Files[Fallback]
		}
		problems := problemsOf(one.Files)
		slices.Sort(problems)
		slices.Sort(one.Problems)
		if !slices.EqualFunc(problems, one.Problems, strings.HasPrefix) {
			t.Errorf("%s: problems %q, want %q", one.Name, problems, one.Problems)
		}
		if len(problems) > 0 {
			continue
		}
		report := func(key, problem string) { t.Errorf("%s: %s %s", one.Name, key, problem) }
		source := textsOf(Fallback, one.Files[Fallback], report)
		for _, says := range one.Says {
			name, key, want := says[0].(string), says[1].(string), says[3].(string)
			var args []any
			for argument, value := range says[2].(map[string]any) {
				if number, ok := value.(float64); ok {
					value = int64(number)
				}
				args = append(args, argument, value)
			}
			if got := textsOf(name, one.Files[name], report).over(source).Say(key, args...); got != want {
				t.Errorf("%s: %s of %s with %v is %q, want %q", one.Name, key, name, args, got, want)
			}
		}
	}
}

// Every text of every file with every case, a few numbers and a word in every other place: none is empty or shows how it
// is written.
func TestEveryTextSaysSomething(t *testing.T) {
	files := filesOnDisk(t)
	source := textsOf(Fallback, files[Fallback], func(string, string) {})
	for name, raw := range files {
		texts := textsOf(name, raw, func(string, string) {}).over(source)
		for key, original := range source.byKey {
			arguments, err := argumentsOf(original.elements)
			if err != nil {
				t.Fatal(err)
			}
			// What a language leaves empty for a case that does not come up is no text.
			for _, args := range samples(arguments) {
				said := texts.Say(key, args...)
				if strings.TrimSpace(said) == "" || strings.ContainsAny(said, "{}") || strings.Contains(said, "%!") {
					t.Errorf("%s.json: %s with %v says %q", name, key, args, said)
				}
			}
		}
	}
}

// samples are lists of arguments for a message that show all of its cases.
func samples(arguments map[string]argument) [][]any {
	all := [][]any{nil}
	for name, one := range arguments {
		values := []any{"Ada"}
		if one.number {
			values = []any{0, 1, 2, 3, 5, 11, 21, 100, 1204, 1_000_000}
		}
		if one.cases != nil {
			values = nil
			for _, value := range one.cases {
				if value != "other" || len(one.cases) == 2 {
					values = append(values, value)
				}
			}
		}
		var longer [][]any
		for _, args := range all {
			for _, value := range values {
				longer = append(longer, append(slices.Clone(args), name, value))
			}
		}
		all = longer
	}
	return all
}

// A day that reads like another one is worse than an English one. A translation that leaves out a month or a weekday
// passes every other check.
func TestEveryDayIsToldApart(t *testing.T) {
	files := filesOnDisk(t)
	source := textsOf(Fallback, files[Fallback], func(string, string) {})
	for name, raw := range files {
		texts := textsOf(name, raw, func(string, string) {}).over(source)
		seen := map[string]time.Time{}
		for at := time.Date(2027, time.January, 1, 12, 0, 0, 0, time.UTC); at.Year() == 2027; at = at.AddDate(0, 0, 1) {
			day, moment := texts.Day(at), texts.Moment(at)
			for _, said := range []string{day, moment} {
				if other, ok := seen[said]; ok {
					t.Errorf("%s.json: %s and %s both read %q", name, other.Format(time.DateOnly), at.Format(time.DateOnly), said)
				}
				seen[said] = at
			}
			if !strings.Contains(day, "2027") || !strings.Contains(moment, "12:00") {
				t.Errorf("%s.json: %s reads %q and %q", name, at.Format(time.DateOnly), day, moment)
			}
		}
		for key, months := range map[string]string{"dates.day": "month", "dates.moment": "month weekday"} {
			for _, argument := range strings.Fields(months) {
				for _, one := range casesOf(texts.byKey[key].elements, argument) {
					for _, value := range casesOf(source.byKey[key].elements, argument)[0] {
						if !slices.Contains(one, value) {
							t.Errorf("%s.json: %s lacks the %s %s", name, key, argument, value)
						}
					}
				}
			}
		}
	}
}

func TestADayAsEachLanguageWritesIt(t *testing.T) {
	at := time.Date(2027, time.March, 5, 23, 30, 0, 0, time.FixedZone("far", 14*3600))
	for name, want := range map[string][2]string{
		German:  {"05.03.2027", "Fr, 05.03., 23:30"},
		English: {"5 March 2027", "Fri, 5 Mar, 23:30"},
		French:  {"5 mars 2027", "ven. 5 mars à 23:30"},
		"xx":    {"5 March 2027", "Fri, 5 Mar, 23:30"},
	} {
		if got := [2]string{In(name).Day(at), In(name).Moment(at)}; got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
	// French has a word of its own for the first of a month.
	if got := In(French).Day(at.AddDate(0, 0, -4)); got != "1er mars 2027" {
		t.Errorf("the first is %q", got)
	}
}

func filesOnDisk(t *testing.T) map[string]json.RawMessage {
	t.Helper()
	entries, err := os.ReadDir("messages")
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]json.RawMessage{}
	for _, entry := range entries {
		name, ok := strings.CutSuffix(entry.Name(), ".json")
		if !ok {
			t.Errorf("messages/%s is no file with texts", entry.Name())
			continue
		}
		if found[name], err = os.ReadFile("messages/" + entry.Name()); err != nil {
			t.Fatal(err)
		}
	}
	return found
}

// problemsOf returns what is wrong with the files of the languages, in the words of the web client's generator
// (apps/web/scripts/messages.ts), which refuses the same.
func problemsOf(files map[string]json.RawMessage) []string {
	var problems []string
	reporter := func(name string) func(key, problem string) {
		return func(key, problem string) { problems = append(problems, name+".json: "+key+" "+problem) }
	}
	report := reporter(Fallback)
	source := flatten(files[Fallback], report)
	arguments := map[string]map[string]argument{}
	for key, message := range source {
		elements, err := read(message)
		if err == nil && len(elements) == 0 {
			err = fmt.Errorf("is empty")
		}
		if err == nil {
			err = checkForms(elements, rulesOf(language.English))
		}
		var takes map[string]argument
		if err == nil {
			takes, err = argumentsOf(elements)
		}
		if err != nil {
			// Said once, and not for each translation as well.
			report(key, err.Error())
			continue
		}
		arguments[key] = takes
	}
	for name, raw := range files {
		if name == Fallback {
			continue
		}
		tag, err := language.Parse(name)
		if err != nil || tag.String() != name {
			problems = append(problems, name+`.json: is not named after a language, such as "pl" or "zh-Hant"`)
			continue
		}
		report := reporter(name)
		texts := flatten(raw, report)
		for key, expected := range arguments {
			message := texts[key]
			if message == "" {
				if slices.Contains(complete, name) {
					report(key, "is missing")
				}
				continue
			}
			elements, err := read(message)
			if err == nil {
				err = checkAgainst(expected, elements)
			}
			if err == nil {
				err = checkForms(elements, rulesOf(tag))
			}
			if err != nil {
				report(key, err.Error())
			}
		}
		for key := range texts {
			if _, ok := source[key]; !ok && slices.Contains(complete, name) {
				report(key, "is not in "+Fallback+".json")
			}
		}
	}
	return problems
}

var quotedPlaceholder = regexp.MustCompile(`\p{L}'[{}#]`)

func read(message string) ([]element, error) {
	if quotedPlaceholder.MatchString(message) {
		return nil, fmt.Errorf("has a straight apostrophe right before a placeholder, which quotes it: write ’ instead")
	}
	elements, err := parse(message)
	if err != nil {
		return nil, fmt.Errorf("%s", notValid(err))
	}
	each(elements, func(one element) {
		switch {
		case err != nil:
		case !name.MatchString(one.text):
			err = fmt.Errorf("needs a name for its placeholder {%s}", one.text)
		case one.kind == choice && !allNames(one.cases):
			err = fmt.Errorf("has a case of {%s} whose name is no word", one.text)
		}
	})
	return elements, err
}

func allNames(cases map[string][]element) bool {
	for one := range cases {
		if !name.MatchString(one) {
			return false
		}
	}
	return true
}

// each calls use for every placeholder of a message, those inside the cases of another one included.
func each(elements []element, use func(element)) {
	for _, one := range elements {
		if one.kind != literal && one.kind != count {
			use(one)
		}
		for _, name := range slices.Sorted(maps.Keys(one.cases)) {
			each(one.cases[name], use)
		}
	}
}

// casesOf returns what a message selects by an argument, for each time it does.
func casesOf(elements []element, argument string) [][]string {
	var found [][]string
	each(elements, func(one element) {
		if one.text == argument && one.cases != nil {
			found = append(found, slices.Collect(maps.Keys(one.cases)))
		}
	})
	return found
}

// argument is what a message takes for a placeholder: a text, a number, or one of the cases it selects from.
type argument struct {
	number bool
	cases  []string
}

func argumentsOf(elements []element) (map[string]argument, error) {
	found := map[string]argument{}
	var err error
	each(elements, func(one element) {
		known := found[one.text]
		switch one.kind {
		case number, plural, ordinal:
			known.number = true
		case choice:
			for _, name := range slices.Sorted(maps.Keys(one.cases)) {
				if !slices.Contains(known.cases, name) {
					known.cases = append(known.cases, name)
				}
			}
		}
		if known.number && known.cases != nil && err == nil {
			err = fmt.Errorf("uses {%s} as a number and as a case", one.text)
		}
		found[one.text] = known
	})
	each(elements, func(one element) {
		if one.kind == placeholder && found[one.text].cases != nil && err == nil {
			err = fmt.Errorf("shows {%s} itself, which only selects between cases", one.text)
		}
	})
	return found, err
}

// checkForms looks for the plural forms the language needs to count, and for ones it does not have.
func checkForms(elements []element, own *rules) error {
	var err error
	each(elements, func(one element) {
		if one.kind != plural && one.kind != ordinal || err != nil {
			return
		}
		var missing, unknown []string
		for n := range int64(200) {
			form := own.form(one.kind, n)
			if _, ok := one.cases[form]; !ok && !slices.Contains(missing, form) {
				missing = append(missing, form)
			}
		}
		known := formsOf(own, one.kind)
		for _, name := range slices.Sorted(maps.Keys(one.cases)) {
			if !strings.HasPrefix(name, "=") && !slices.Contains(known, name) {
				unknown = append(unknown, name)
			}
		}
		switch {
		case missing != nil:
			err = fmt.Errorf(`lacks the plural form "%s" of {%s}`, strings.Join(missing, `", "`), one.text)
		case unknown != nil:
			err = fmt.Errorf(`has the plural form "%s", which the language does not use ("=0" is for 0)`, strings.Join(unknown, `", "`))
		}
	})
	return err
}

// formsOf returns every form of a language, those included that only fractions and millions have.
func formsOf(own *rules, kind elementKind) []string {
	known := []string{"other"}
	for n := range int64(200) {
		known = append(known, own.form(kind, n), own.form(kind, n*1_000_000))
		if kind == plural {
			known = append(known, formNames[forms.Cardinal.MatchPlural(own.tag, int(n), 1, 1, 5, 5)],
				formNames[forms.Cardinal.MatchPlural(own.tag, int(n), 1, 1, 1, 1)], formNames[forms.Cardinal.MatchPlural(own.tag, int(n), 1, 0, 0, 0)])
		}
	}
	return known
}

// checkAgainst holds a translation to what its source takes.
func checkAgainst(source map[string]argument, elements []element) error {
	own, err := argumentsOf(elements)
	if err != nil {
		return err
	}
	for _, name := range slices.Sorted(maps.Keys(own)) {
		expected, ok := source[name]
		if !ok {
			return fmt.Errorf("has the placeholder {%s}, which the English text does not have", name)
		}
		unknown := slices.DeleteFunc(slices.Clone(own[name].cases), func(one string) bool { return slices.Contains(expected.cases, one) })
		switch {
		case len(unknown) > 0:
			return fmt.Errorf(`selects {%s} by "%s", which the English text does not know`, name, strings.Join(unknown, `", "`))
		case own[name].cases == nil && expected.cases != nil:
			return fmt.Errorf("shows {%s} itself, which only selects between cases", name)
		case own[name].number && !expected.number:
			return fmt.Errorf("uses {%s} as a number, which it is not in the English text", name)
		}
	}
	var missing []string
	for _, name := range slices.Sorted(maps.Keys(source)) {
		if _, ok := own[name]; !ok {
			missing = append(missing, name)
		}
	}
	if missing != nil {
		return fmt.Errorf("lacks the placeholder {%s}", strings.Join(missing, "}, {"))
	}
	return nil
}

// A count comes from the database, from len or from a setting; whatever its type, it is no 0.
func TestANumberOfAnyTypeIsWritten(t *testing.T) {
	for _, count := range []any{3, int16(3), int32(3), int64(3), uint(3), uint8(3), uint64(3)} {
		if got := In(English).Say("signIn.valid", "minutes", count); !strings.Contains(got, "3 minutes") {
			t.Errorf("with a %T it says %q", count, got)
		}
	}
}

// Every request says its texts with the same rules of a language. The race detector looks at this one.
func TestTextsAreSaidAtOnce(t *testing.T) {
	texts := In(German)
	var all sync.WaitGroup
	for range 8 {
		all.Go(func() {
			for n := range 200 {
				texts.Say("commands.answers.whoAndMore", "names", "Ada", "count", 1000+n)
			}
		})
	}
	all.Wait()
}
