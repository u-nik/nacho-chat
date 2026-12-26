//go:build integration

package apptest

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// Domain is an installation whose domain packages a test calls itself, put together as api does (api.NewServices). Its
// methods bring about what most tests start from; what a test is about, it calls on the services.
type Domain struct {
	*App
	*api.Services
}

// NewDomain puts the domain packages together over a database of the test's own.
func NewDomain(t *testing.T) *Domain {
	t.Helper()
	a := New(t, "https://app.nacho.example", testenv.Database(t), nil)
	services, err := api.NewServices(a.Deps)
	if err != nil {
		t.Fatal(err)
	}
	return &Domain{App: a, Services: services}
}

// Person is somebody with an account. As an Actor they act in internal/spaces, as their Principal in internal/chat and
// internal/workflows.
type Person struct {
	Name string
	spaces.Actor
}

// Person creates an account that carries name, with the address <name>@example.com. No sign-in is behind it.
func (d *Domain) Person(t *testing.T, name string) *Person {
	t.Helper()
	shown := strings.ToUpper(name[:1]) + name[1:]
	account, err := dbgen.New(d.Database.Pool).EnsureAccount(t.Context(), dbgen.EnsureAccountParams{
		ID: uuid.New(), Email: name + "@example.com", Name: shown,
	})
	if err != nil {
		t.Fatalf("account of %s: %v", name, err)
	}
	return &Person{Name: shown, Actor: spaces.Actor{AccountID: account, Language: "en"}}
}

// Space creates a space owned by who.
func (d *Domain) Space(t *testing.T, who *Person, slug string) openapi.Space {
	t.Helper()
	space, err := d.Spaces.Create(t.Context(), who.Actor, openapi.SpaceCreate{Name: strings.ToUpper(slug[:1]) + slug[1:], Slug: slug})
	if err != nil {
		t.Fatalf("space %s: %v", slug, err)
	}
	return space
}

// Join makes who a member of the space through a link of inviter. The link is for this one use, so that it leaves no
// open invitation behind.
func (d *Domain) Join(t *testing.T, inviter *Person, space openapi.Space, who *Person) openapi.Member {
	t.Helper()
	once := 1
	invitation, err := d.Spaces.CreateInvitation(t.Context(), inviter.Actor, space.Id, openapi.InvitationCreate{Kind: openapi.Link, MaxUses: &once})
	if err != nil {
		t.Fatalf("invitation of %s: %v", who.Name, err)
	}
	_, token, found := strings.Cut(*invitation.Url, "/invitations/")
	if !found {
		t.Fatalf("link invitation carries the address %s", *invitation.Url)
	}
	accepted, _, err := d.Spaces.AcceptInvitation(t.Context(), who.Actor, token)
	if err != nil {
		t.Fatalf("%s joins %s: %v", who.Name, space.Slug, err)
	}
	return accepted.Member
}

// MainChannel returns the channel every member of the space belongs to.
func (d *Domain) MainChannel(t *testing.T, who *Person, space openapi.Space) openapi.Conversation {
	t.Helper()
	list, err := d.Chat.ListConversations(t.Context(), who.Principal(), space.Id, nil, nil)
	if err != nil {
		t.Fatalf("conversations of %s: %v", who.Name, err)
	}
	for _, conversation := range list.Items {
		if conversation.IsMain {
			return conversation
		}
	}
	t.Fatalf("%s is in no main channel of %s", who.Name, space.Slug)
	return openapi.Conversation{}
}

// Channel creates a public channel in the space.
func (d *Domain) Channel(t *testing.T, who *Person, space openapi.Space, name string) openapi.Conversation {
	t.Helper()
	channel, err := d.Chat.CreateChannel(t.Context(), who.Principal(), space.Id, openapi.ChannelCreate{Name: name})
	if err != nil {
		t.Fatalf("channel %s: %v", name, err)
	}
	return channel
}

// Say sends a message as who.
func (d *Domain) Say(t *testing.T, who *Person, space openapi.Space, conversation uuid.UUID, text string) openapi.Message {
	t.Helper()
	message, _, err := d.Chat.CreateMessage(t.Context(), who.Principal(), space.Id, conversation, openapi.ConversationMessageCreate{ClientId: uuid.New(), Body: text})
	if err != nil {
		t.Fatalf("%s says %q: %v", who.Name, text, err)
	}
	return message
}

// Conversation returns a conversation as who sees it now.
func (d *Domain) Conversation(t *testing.T, who *Person, space openapi.Space, conversation uuid.UUID) openapi.Conversation {
	t.Helper()
	found, err := d.Chat.GetConversation(t.Context(), who.Principal(), space.Id, conversation)
	if err != nil {
		t.Fatalf("%s reads a conversation: %v", who.Name, err)
	}
	return found
}

// Refused reports whether a call was refused with this code, for these fields as "field: code" if there are any.
func Refused(err error, code apierror.Code, fields ...string) bool {
	var refusal *apierror.Error
	if !errors.As(err, &refusal) || refusal.Code != code || len(refusal.Fields) != len(fields) {
		return false
	}
	for i, field := range refusal.Fields {
		if field.Field+": "+field.Code != fields[i] {
			return false
		}
	}
	return true
}
