//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// directsOf returns a page of the direct messages of who in the space.
func (a *app) directsOf(t *testing.T, who *person, space openapi.Space, query string) openapi.DirectConversationList {
	t.Helper()
	return into[openapi.DirectConversationList](t, a.call(t, who, http.MethodGet, spacePath(space, "/direct-conversations")+query, nil), http.StatusOK)
}

// The direct messages with what was said last in each (docs/specification.md 3.6) are everybody's own, in one space.
// What is in the list, and in which order, is tested in internal/chat.
func TestTheDirectMessagesAreOnesOwnInOneSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	open := func(member uuid.UUID) openapi.Conversation {
		t.Helper()
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"), object{"memberIds": []uuid.UUID{member}})
		if got.status != http.StatusOK && got.status != http.StatusCreated {
			t.Fatalf("open a direct message: status %d, body %q", got.status, got.body)
		}
		return into[openapi.Conversation](t, got, got.status)
	}
	own, direct := open(acme.Membership.MemberId), open(bobMember.Id)
	note := a.say(t, ada, acme, own.Id, "a note")
	into[openapi.Message](t, a.call(t, bob, http.MethodPut, conversationPath(acme, direct.Id, "/messages/"+a.say(t, ada, acme, direct.Id, "hello").Id.String()+"/reactions/"+url.PathEscape("👍")), nil), http.StatusOK)

	list := a.directsOf(t, ada, acme, "")
	if len(list.Items) != 2 || list.NextCursor != nil || list.Items[0].ConversationId != direct.Id || list.Items[1].ConversationId != own.Id {
		t.Fatalf("ada's direct messages = %+v", list)
	}
	// The message is the one the history shows, with everything on it.
	if last := list.Items[0].LastMessage; last == nil || last.Body != "hello" || last.Author.Id != acme.Membership.MemberId || len(last.Reactions) != 1 {
		t.Errorf("the last message = %+v", last)
	}
	if last := list.Items[1].LastMessage; last == nil || last.Id != note.Id {
		t.Errorf("the last note = %+v", last)
	}

	first := a.directsOf(t, ada, acme, "?limit=1")
	if len(first.Items) != 1 || first.NextCursor == nil {
		t.Fatalf("a page of one = %+v", first)
	}
	second := a.directsOf(t, ada, acme, "?limit=1&cursor="+url.QueryEscape(*first.NextCursor))
	if got := []uuid.UUID{first.Items[0].ConversationId, second.Items[0].ConversationId}; !slices.Equal(got, []uuid.UUID{direct.Id, own.Id}) || second.NextCursor != nil {
		t.Errorf("in pages of one: %v, then %+v", got, second.NextCursor)
	}
	for _, query := range []string{"?cursor=nonsense", "?limit=0", "?limit=101", "?limit=many"} {
		if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/direct-conversations")+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", query, got.status, got.body)
		}
	}

	// A member of another space learns nothing about this one, not even that it exists.
	for name, got := range map[string]answer{
		"somebody of another space": a.call(t, eve, http.MethodGet, spacePath(acme, "/direct-conversations"), nil),
		"ada in a space of others":  a.call(t, ada, http.MethodGet, spacePath(globex, "/direct-conversations"), nil),
		"in a space there is not":   a.call(t, ada, http.MethodGet, "/api/v1/spaces/"+uuid.NewString()+"/direct-conversations", nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
}

// The view belongs to people: no token reads it, whatever it may read otherwise.
func TestABotDoesNotReadTheDirectMessagesOfAMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	secret := a.token(t, ada, acme, a.bot(t, ada, acme, "deploy").Id, "conversations:read", "messages:read").Secret
	if got := a.asBot(t, secret, http.MethodGet, spacePath(acme, "/conversations"), nil); got.status != http.StatusOK {
		t.Fatalf("the bot's conversations: status %d, body %q", got.status, got.body)
	}
	if got := a.asBot(t, secret, http.MethodGet, spacePath(acme, "/direct-conversations"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("status %d, body %q", got.status, got.body)
	}
}
