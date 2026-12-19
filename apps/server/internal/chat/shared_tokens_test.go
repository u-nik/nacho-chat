package chat

import (
	"testing"

	"github.com/google/uuid"
)

// A copied text means in the other space what it meant here: members with a stand-in there are mentioned as the
// stand-in, the stand-ins of the other space's people as those people, the shared channel as its copy; everything
// else becomes plain text, also a member or stand-in who does not belong to the conversation.
func TestTheCopyOfATextKeepsWhatItsTokensMean(t *testing.T) {
	ada, ben, carla, dora, emil, finn := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	adaThere, benHere, emilThere, finnHere := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	group, shared, sharedThere, other, gone := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	texts := tokenTexts{
		members: map[uuid.UUID]memberText{
			ada:   {name: "Ada"},
			ben:   {name: "Ben (Globex)", peer: &benHere},
			carla: {name: "Carla"},
			dora:  {name: "Dora", foreign: true},
			emil:  {name: "Emil", outside: true},
			finn:  {name: "Finn (Globex)", peer: &finnHere, outside: true},
		},
		groups: map[uuid.UUID]string{group: "design"},
		channels: map[uuid.UUID]channelText{
			shared: {name: "launch", peer: &sharedThere},
			other:  {name: "internal"},
		},
	}
	standIns := map[uuid.UUID]uuid.UUID{ada: adaThere, emil: emilThere}
	cases := []struct{ name, body, want string }{
		{"a member with a stand-in", "hi <@" + ada.String() + ">", "hi <@" + adaThere.String() + ">"},
		{"the stand-in of the other space's person", "<@" + ben.String() + "> ok", "<@" + benHere.String() + "> ok"},
		{"a member without a stand-in", "ask <@" + carla.String() + ">", "ask @Carla"},
		{"an external member of a third space", "ask <@" + dora.String() + ">", "ask @Dora"},
		{"a member outside the conversation, even with a stand-in", "ask <@" + emil.String() + ">", "ask @Emil"},
		{"a stand-in outside the conversation", "ask <@" + finn.String() + ">", "ask @Finn (Globex)"},
		{"everybody", "<@channel> and <@here>", "<@channel> and <@here>"},
		{"a group", "<@&" + group.String() + "> please", "@design please"},
		{"the shared channel", "see <#" + shared.String() + ">", "see <#" + sharedThere.String() + ">"},
		{"another channel", "see <#" + other.String() + ">", "see #internal"},
		{"a member nobody knows", "<@" + gone.String() + ">", "<\\@" + gone.String() + ">"},
		{"text without tokens", "just words", "just words"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := translateText(tc.body, texts, standIns); got != tc.want {
				t.Errorf("translateText(%q) = %q, want %q", tc.body, got, tc.want)
			}
		})
	}
}

// A name put in as text mentions nobody, even if it reads like a token: whoever calls themselves "<@id>" does not
// get to mention that member of the other space.
func TestANameInACopyFormsNoToken(t *testing.T) {
	carla, victim := uuid.New(), uuid.New()
	texts := tokenTexts{members: map[uuid.UUID]memberText{carla: {name: "<@" + victim.String() + ">"}}}
	got := translateText("<@"+carla.String()+">", texts, nil)
	if named := mentionsIn(got); len(named.members) != 0 || named.everyone {
		t.Fatalf("translateText = %q, which mentions %v", got, named)
	}
	texts = tokenTexts{members: map[uuid.UUID]memberText{carla: {name: "<@channel>"}}}
	if named := mentionsIn(translateText("<@"+carla.String()+">", texts, nil)); named.everyone {
		t.Fatal("a name addresses everybody")
	}
}

// An emoji of the space a text comes from is nothing in the other space: the copy shows its name, and the token of an
// emoji nobody knows stays as it was (docs/specification.md 3.28).
func TestAnEmojiOfTheSpaceBecomesItsNameInTheCopy(t *testing.T) {
	party, gone, ada := uuid.New(), uuid.New(), uuid.New()
	texts := tokenTexts{
		members: map[uuid.UUID]memberText{ada: {name: "Ada"}},
		emoji:   map[uuid.UUID]string{party: "party_parrot"},
	}
	body := "<:" + party.String() + "> <@" + ada.String() + "> <:" + gone.String() + ">"
	want := ":party_parrot: @Ada <:" + gone.String() + ">"
	if got := translateText(body, texts, nil); got != want {
		t.Errorf("translateText(%q) = %q, want %q", body, got, want)
	}
}
