package chat

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// A form is checked as a part of the message or the step that carries it (docs/specification.md 3.25). The client
// checks the same cases (apps/web/tests/unit/workflow-forms.test.mjs).
func TestAFormIsChecked(t *testing.T) {
	text := func(key, label string) openapi.FormField {
		return openapi.FormField{Key: key, Label: label, Type: openapi.FormFieldText}
	}
	pick := func(options ...string) openapi.FormField {
		return openapi.FormField{Key: "size", Label: "Size", Type: openapi.FormFieldSelect, Options: &options}
	}
	many := make([]openapi.FormField, MaxFormFields+1)
	for i := range many {
		many[i] = text("f"+strings.Repeat("x", i), "Field")
	}
	options := make([]string, MaxFormOptions+1)
	for i := range options {
		options[i] = "Option " + strings.Repeat("x", i)
	}
	for name, test := range map[string]struct {
		title    string
		intro    string
		fields   []openapi.FormField
		complete bool
		want     string
	}{
		"fine":                    {"Trip", "", []openapi.FormField{text("where", "Where"), pick("S", "M")}, true, ""},
		"every type":              {"Trip", "Tell us", []openapi.FormField{text("a", "A"), {Key: "b", Label: "B", Type: openapi.FormFieldLongText}, pick("S", "M"), {Key: "c", Label: "C", Type: openapi.FormFieldCheckbox}, {Key: "d", Label: "D", Type: openapi.FormFieldDate}, {Key: "e", Label: "E", Type: openapi.FormFieldMember}, {Key: "f", Label: "F", Type: openapi.FormFieldChannel}}, true, ""},
		"no title":                {" ", "", []openapi.FormField{text("a", "A")}, true, "invalid_request f.title: required"},
		"a long title":            {strings.Repeat("x", MaxFormTitleLength+1), "", []openapi.FormField{text("a", "A")}, true, "invalid_request f.title: too_long"},
		"a long intro":            {"Trip", strings.Repeat("x", MaxFormIntroLength+1), []openapi.FormField{text("a", "A")}, true, "invalid_request f.intro: too_long"},
		"no field":                {"Trip", "", nil, true, "invalid_request f.fields: required"},
		"too many fields":         {"Trip", "", many, true, "invalid_request f.fields: too_long"},
		"no key":                  {"Trip", "", []openapi.FormField{text("", "A")}, true, "invalid_request f.fields[0].key: required"},
		"a key spelled wrong":     {"Trip", "", []openapi.FormField{text("Where", "A")}, true, "invalid_request f.fields[0].key: invalid"},
		"a long key":              {"Trip", "", []openapi.FormField{text("a"+strings.Repeat("x", maxFieldKeyLength), "A")}, true, "invalid_request f.fields[0].key: too_long"},
		"the key of the filler":   {"Trip", "", []openapi.FormField{text("member", "A")}, true, "invalid_request f.fields[0].key: invalid"},
		"a key twice":             {"Trip", "", []openapi.FormField{text("a", "A"), text("a", "B")}, true, "invalid_request f.fields[1].key: invalid"},
		"no label":                {"Trip", "", []openapi.FormField{text("a", " ")}, true, "invalid_request f.fields[0].label: required"},
		"a long label":            {"Trip", "", []openapi.FormField{text("a", strings.Repeat("x", MaxFormLabelLength+1))}, true, "invalid_request f.fields[0].label: too_long"},
		"a long hint":             {"Trip", "", []openapi.FormField{{Key: "a", Label: "A", Type: openapi.FormFieldText, Hint: ptr(strings.Repeat("x", MaxFormHintLength+1))}}, true, "invalid_request f.fields[0].hint: too_long"},
		"a type":                  {"Trip", "", []openapi.FormField{{Key: "a", Label: "A", Type: "colour"}}, true, "invalid_request f.fields[0].type: invalid"},
		"options of a text":       {"Trip", "", []openapi.FormField{{Key: "a", Label: "A", Type: openapi.FormFieldText, Options: &[]string{"S", "M"}}}, true, "invalid_request f.fields[0].options: not_allowed"},
		"a select without any":    {"Trip", "", []openapi.FormField{pick()}, true, "invalid_request f.fields[0].options: required"},
		"a select with one":       {"Trip", "", []openapi.FormField{pick("S")}, true, "invalid_request f.fields[0].options: too_short"},
		"too many options":        {"Trip", "", []openapi.FormField{pick(options...)}, true, "invalid_request f.fields[0].options: too_long"},
		"an empty option":         {"Trip", "", []openapi.FormField{pick("S", " ")}, true, "invalid_request f.fields[0].options[1]: required"},
		"a long option":           {"Trip", "", []openapi.FormField{pick("S", strings.Repeat("x", MaxFormOptionLength+1))}, true, "invalid_request f.fields[0].options[1]: too_long"},
		"an option twice":         {"Trip", "", []openapi.FormField{pick("S", "S ")}, true, "invalid_request f.fields[0].options[1]: invalid"},
		"a draft without all":     {"", "", []openapi.FormField{{Key: "", Label: "", Type: openapi.FormFieldSelect}}, false, ""},
		"a draft spelled wrong":   {"", "", []openapi.FormField{text("Where", "")}, false, "invalid_request f.fields[0].key: invalid"},
		"a draft with one option": {"", "", []openapi.FormField{pick("S")}, false, ""},
	} {
		fields := &validate.Fields{}
		form := ReadForm(fields, "f", test.title, test.intro, test.fields, test.complete)
		if got := refusal(t, fields.Err()); got != test.want {
			t.Errorf("%s: %q, want %q", name, got, test.want)
		}
		if test.want != "" {
			continue
		}
		for i, field := range form.Fields {
			if field.Hint == nil || field.Required == nil || (field.Type == openapi.FormFieldSelect) != (field.Options != nil) {
				t.Errorf("%s: field %d is stored as %+v", name, i, field)
			}
		}
	}
}

// The answers are checked against the form, the same way whether the form opens at the start or comes in a message.
// The client checks the same cases (apps/web/tests/unit/workflow-forms.test.mjs).
func TestTheAnswersFitTheForm(t *testing.T) {
	member := uuid.MustParse("00000000-0000-0000-0000-00000000000a")
	channel := uuid.MustParse("00000000-0000-0000-0000-00000000000b")
	field := func(key string, kind openapi.FormFieldType, required bool) openapi.FormField {
		f := openapi.FormField{Key: key, Label: key, Type: kind, Required: &required}
		if kind == openapi.FormFieldSelect {
			f.Options = &[]string{"S", "M"}
		}
		return f
	}
	form := openapi.Form{Title: "Trip", Fields: []openapi.FormField{
		field("text", openapi.FormFieldText, false),
		field("long", openapi.FormFieldLongText, false),
		field("size", openapi.FormFieldSelect, false),
		field("ok", openapi.FormFieldCheckbox, false),
		field("day", openapi.FormFieldDate, false),
		field("who", openapi.FormFieldMember, false),
		field("where", openapi.FormFieldChannel, false),
	}}
	required := openapi.Form{Title: "Trip", Fields: []openapi.FormField{}}
	for _, f := range form.Fields {
		f.Required = ptr(true)
		required.Fields = append(required.Fields, f)
	}
	for name, test := range map[string]struct {
		form    openapi.Form
		answers map[string]string
		want    string
		values  map[string]string
	}{
		"nothing": {form, map[string]string{}, "", map[string]string{
			"text": "", "long": "", "size": "", "ok": "no", "day": "", "who": "", "where": "",
		}},
		"everything": {form, map[string]string{
			"text": " Rome ", "long": "Line\nline", "size": " M", "ok": "yes", "day": "2026-12-24", "who": member.String(), "where": channel.String(),
		}, "", map[string]string{
			"text": "Rome", "long": "Line\nline", "size": "M", "ok": "yes", "day": "2026-12-24", "who": member.String(), "where": channel.String(),
		}},
		"a key the form does not have": {form, map[string]string{"other": "x"}, "invalid_request answers: invalid", nil},
		"a long text":                  {form, map[string]string{"text": strings.Repeat("x", MaxFormTextLength+1)}, "invalid_request answers.text: too_long", nil},
		"two lines in a text":          {form, map[string]string{"text": "a\nb"}, "invalid_request answers.text: invalid", nil},
		"a long long text":             {form, map[string]string{"long": strings.Repeat("x", MaxFormLongTextLength+1)}, "invalid_request answers.long: too_long", nil},
		"an option the select lacks":   {form, map[string]string{"size": "L"}, "invalid_request answers.size: invalid", nil},
		"a checkbox":                   {form, map[string]string{"ok": "true"}, "invalid_request answers.ok: invalid", nil},
		"a day that does not exist":    {form, map[string]string{"day": "2026-02-30"}, "invalid_request answers.day: invalid", nil},
		"a day written otherwise":      {form, map[string]string{"day": "24.12.2026"}, "invalid_request answers.day: invalid", nil},
		"a day without its zero":       {form, map[string]string{"day": "2026-1-02"}, "invalid_request answers.day: invalid", nil},
		"a day of the first century":   {form, map[string]string{"day": "0026-12-24"}, "", map[string]string{"day": "0026-12-24"}},
		"a leap day of the year zero":  {form, map[string]string{"day": "0000-02-29"}, "", map[string]string{"day": "0000-02-29"}},
		"no leap day in the year 100":  {form, map[string]string{"day": "0100-02-29"}, "invalid_request answers.day: invalid", nil},
		"other spellings of an ID": {form, map[string]string{
			"who": "urn:uuid:" + member.String(), "where": strings.ReplaceAll(channel.String(), "-", ""),
		}, "", map[string]string{"who": member.String(), "where": channel.String()}},
		"an ID in braces": {form, map[string]string{
			"who": "{" + member.String() + "}", "where": strings.ToUpper(channel.String()),
		}, "", map[string]string{"who": member.String(), "where": channel.String()}},
		"an ID with a dash too many": {form, map[string]string{"who": member.String() + "-"}, "invalid_request answers.who: invalid", nil},
		"no member":                  {form, map[string]string{"who": "ann"}, "invalid_request answers.who: invalid", nil},
		"the nil member":             {form, map[string]string{"who": uuid.Nil.String()}, "invalid_request answers.who: invalid", nil},
		"no channel":                 {form, map[string]string{"where": "#general"}, "invalid_request answers.where: invalid", nil},
		"required and missing":       {required, map[string]string{"text": " "}, "invalid_request answers.text: required answers.long: required answers.size: required answers.ok: required answers.day: required answers.who: required answers.where: required", nil},
		"a required checkbox not ticked": {required, map[string]string{
			"text": "a", "long": "b", "size": "S", "ok": "no", "day": "2026-12-24", "who": member.String(), "where": channel.String(),
		}, "invalid_request answers.ok: required", nil},
	} {
		fields := &validate.Fields{}
		answers, members, channels := readAnswers(fields, test.form, test.answers)
		if got := refusal(t, fields.Err()); got != test.want {
			t.Errorf("%s: %q, want %q", name, got, test.want)
		}
		if test.values == nil {
			continue
		}
		for key, want := range test.values {
			if answers[key].Value != want {
				t.Errorf("%s: %s = %q, want %q", name, key, answers[key].Value, want)
			}
		}
		if test.answers["who"] != "" && (members["who"] != member || channels["where"] != channel) {
			t.Errorf("%s: members %v, channels %v", name, members, channels)
		}
	}
}
