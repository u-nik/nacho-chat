package commands

import (
	"strings"
	"testing"
	"time"

	// The zones of the tests are known also on a machine without a zone database of its own, as in the binary.
	_ "time/tzdata"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

func TestPauseReadsWhatItOffers(t *testing.T) {
	// 13:30 in Berlin.
	now := time.Date(2027, time.June, 7, 11, 30, 0, 0, time.UTC)
	offered := map[string]openapi.PauseChoice{}
	pause, _ := find("pause")
	for _, language := range locale.Languages {
		choices := pause.offers(language)
		if choices == nil || len(*choices) != 5 {
			t.Fatalf("/pause offers %v in %q", choices, language)
		}
		for i, choice := range *choices {
			if choice.Label == "" || !strings.Contains(locale.In(language).Say(pause.usage), choice.Value) {
				t.Errorf("/pause offers %+v in %q, which its call does not show", choice, language)
			}
			// Whoever types a value of one language must not get what it means in another.
			if other, ok := offered[choice.Value]; ok && other != pauses[i].choice {
				t.Errorf("/pause %s means %s in %q and %s in another language", choice.Value, pauses[i].choice, language, other)
			}
			offered[choice.Value] = pauses[i].choice
		}
	}
	for value, want := range offered {
		for _, typed := range []string{value, strings.ToUpper(value)} {
			update, err := readPause(typed, now, "Europe/Berlin")
			if err != nil || update.PauseFor == nil || *update.PauseFor != want || update.PausedUntil.Given() {
				t.Errorf("/pause %s is %+v (%v), want %s", typed, update, err, want)
			}
		}
	}

	for typed, want := range map[string]string{
		"18:00": "2027-06-07T16:00:00Z",
		// Past for today: the next time the clocks show it.
		"09:00": "2027-06-08T07:00:00Z",
		"9:00":  "2027-06-08T07:00:00Z",
		"13:30": "2027-06-08T11:30:00Z",
	} {
		update, err := readPause(typed, now, "Europe/Berlin")
		if err != nil || update.PauseFor != nil {
			t.Fatalf("/pause %s is %+v (%v)", typed, update, err)
		}
		until, err := update.PausedUntil.Moment()
		if err != nil || until == nil || until.UTC().Format(time.RFC3339) != want {
			t.Errorf("/pause %s ends at %v (%v), want %s", typed, until, err, want)
		}
	}
	for typed, want := range map[string]string{
		"": apierror.FieldRequired, "forever": apierror.FieldInvalid, "25:00": apierror.FieldInvalid, "9:60": apierror.FieldInvalid, "1h now": apierror.FieldInvalid,
	} {
		if _, err := readPause(typed, now, ""); fieldCode(t, err) != want {
			t.Errorf("/pause %q blames the text with %q, want %q", typed, fieldCode(t, err), want)
		}
	}
	if resume, _ := find("resume"); resume.offers(locale.English) != nil {
		t.Error("/resume offers arguments it does not take")
	}
}

func TestAPauseIsAnsweredOnTheClocksOfTheAccount(t *testing.T) {
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	until := time.Date(2027, time.June, 14, 7, 0, 0, 0, time.UTC)
	if got := pausedText(locale.German, until, berlin); got != "Benachrichtigungen sind pausiert bis Mo, 14.06., 09:00 (Europe/Berlin)." {
		t.Errorf("in German: %q", got)
	}
	if got := pausedText(locale.English, until, time.UTC); got != "Notifications are paused until Mon, 14 Jun, 07:00 (UTC)." {
		t.Errorf("in English: %q", got)
	}
	for _, language := range locale.Languages {
		if plain, anyway := resumedText(language, false), resumedText(language, true); plain == "" || plain == anyway {
			t.Errorf("resuming outside the working hours reads the same in %q", language)
		}
	}
}
