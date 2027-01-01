//go:build integration

package chat_test

import (
	"slices"
	"testing"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// What the setting of a space for formulas decides about a message (docs/specification.md 3.7). Who changes it has its
// tests in internal/api; how a text reads with it and without, in internal/linkpreview.

// hasFormulas switches formulas on or off in a space, as an owner does.
func hasFormulas(t *testing.T, d *apptest.Domain, space openapi.Space, on bool) {
	t.Helper()
	d.SQL(t, "update spaces set formulas = $2 where id = $1", space.Id, on)
}

// A word between two dollar signs is a keyword as long as the space has no formulas, for an edit as well, and the
// notification has a heading there as its text. In a shared channel, each space goes by its own setting.
func TestAWordInAFormulaNotifiesWhereTheSpaceHasNone(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, eve, finn := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "eve"), d.Person(t, "finn")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	d.Join(t, ada, acme, bob)
	finnMember := d.Join(t, eve, globex, finn)
	general := d.MainChannel(t, ada, acme)
	listen(t, d, bob, acme, "budget")
	const formula = "$$\n# budget\n$$"

	text := says(t, d, ada, acme, general.Id, formula)
	hears(t, d, "without formulas", bob, reasons{text.Id: openapi.NotificationKindKeyword})
	note, err := d.Chat.GetNotification(t.Context(), bob.Principal(), acme.Id, text.Id, "en")
	if err != nil || note.Body != "$$ budget $$" {
		t.Errorf("without formulas, the notification says %q, %v", note.Body, err)
	}
	hasFormulas(t, d, acme, true)
	if note, err = d.Chat.GetNotification(t.Context(), bob.Principal(), acme.Id, text.Id, "en"); err != nil || note.Body != "$$ # budget $$" {
		t.Errorf("with formulas, the notification says %q, %v", note.Body, err)
	}
	says(t, d, ada, acme, general.Id, formula)
	hears(t, d, "with formulas", bob, reasons{text.Id: openapi.NotificationKindKeyword})
	edits(t, d, ada, acme, text, formula+"\n.")
	hears(t, d, "with formulas, after an edit", bob, reasons{})

	// acme has formulas now, globex has none.
	launch := d.Channel(t, eve, globex, "launch")
	there := share(t, d, eve, globex, launch, ada, acme)
	listen(t, d, finn, globex, "budget")
	listen(t, d, ada, acme, "budget")
	joined(t, d, eve, globex, launch.Id, finnMember.Id)
	sent := d.Say(t, eve, globex, launch.Id, formula)
	notifies(t, d, globex, sent)
	if err := copyMessage(t, d, d.Deps.Store, globex, sent.Id); err != nil {
		t.Fatal(err)
	}
	list, err := d.Chat.ListMessages(t.Context(), ada.Principal(), acme.Id, there.Id, nil, nil, nil)
	if err != nil || len(list.Items) != 1 || list.Items[0].Body != formula {
		t.Fatalf("acme reads %+v, %v, want the copy of the message alone", list.Items, err)
	}
	notifies(t, d, acme, list.Items[0])
	hears(t, d, "in a shared channel, in the space without formulas", finn, reasons{sent.Id: openapi.NotificationKindKeyword})
	hears(t, d, "in a shared channel, in the space with formulas", ada, reasons{})
}

// Which links of a message are its own and which those of the message it forwards is read anew with every switch: no
// preview of the original may be shown, or stay stored, once that is gone.
func TestNoPreviewOfAnOriginalThatIsGoneStaysWithASwitchOfFormulas(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	// The setting holds when the message is sent, and the other one when the original goes.
	for name, formulas := range map[string]bool{"sent-with-formulas": true, "sent-without-formulas": false} {
		hasFormulas(t, d, acme, formulas)
		doomed := d.Channel(t, ada, acme, name)
		original := d.Say(t, ada, acme, doomed.Id, "see https://secret.example/c")
		sent := forward(t, d, ada, acme, general.Id, original.Id, "$$ https://own.example/a $$ https://own.example/b")
		d.SQL(t, `update link_previews set state = 'ready', title = url, image_key = 'previews/' || message_id || position || '-preview.png',
			image_width = 1, image_height = 1 where message_id = $1`, sent.Id)
		all, want := leads(t, d, ada, acme, sent), []string{"https://own.example/b"}
		if !slices.Contains(all, "https://secret.example/c") {
			t.Fatalf("%s: while the original is there, the message previews %q", name, all)
		}
		hasFormulas(t, d, acme, !formulas)
		if got := leads(t, d, ada, acme, sent); !slices.Equal(got, all) {
			t.Errorf("%s: after the switch, the message previews %q, want %q as before", name, got, all)
		}

		// The channel goes with the original, and the job that clears the copy has not come by.
		if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
			t.Fatal(err)
		}
		if got := leads(t, d, ada, acme, sent); !slices.Equal(got, want) {
			t.Errorf("%s: before the job, the message previews %q, want %q", name, got, want)
		}
		for position, address := range all {
			_, _, err := d.Chat.LinkPreviewImage(t.Context(), ada.Principal(), acme.Id, general.Id, sent.Id, position)
			if own := slices.Contains(want, address); own && err != nil || !own && !apptest.Refused(err, apierror.CodeNotFound) {
				t.Errorf("%s: before the job, the picture of %s: %v", name, address, err)
			}
		}
		err := chat.NewForwardsClearWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsClearArgs]{
			JobRow: &rivertype.JobRow{}, Args: chat.ForwardsClearArgs{SpaceID: acme.Id, ConversationID: &doomed.Id},
		})
		if err != nil {
			t.Fatal(err)
		}
		if got := leads(t, d, ada, acme, sent); !slices.Equal(got, want) {
			t.Errorf("%s: after the job, the message previews %q, want %q", name, got, want)
		}
		if n := d.Count(t, "select count(*) from link_previews where message_id = $1", sent.Id); n != len(want) {
			t.Errorf("%s: %d previews are left, want %d", name, n, len(want))
		}
		if n := d.Count(t, "select count(*) from link_preview_images_removed where object_key like 'previews/' || $1 || '%'", sent.Id.String()); n != len(all)-len(want) {
			t.Errorf("%s: %d pictures go, want %d", name, n, len(all)-len(want))
		}
	}
}

// leads is where the previews of a message lead, as who sees them.
func leads(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message) []string {
	t.Helper()
	urls := []string{}
	for _, preview := range *shown(t, d, who, space, message).Previews {
		urls = append(urls, preview.Url)
	}
	return urls
}
