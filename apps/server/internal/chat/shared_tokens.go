package chat

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A message copied into the other space of a shared conversation keeps what its tokens mean there
// (docs/specification.md 3.27): a member who has a stand-in there is mentioned as the stand-in, an external member
// who stands for somebody of the other space is mentioned as that person, and the shared conversation as its copy.
// Everybody and everything else becomes the name it had, as plain text: a group or another channel of this space
// means nothing there, nor does a member who does not belong to the conversation, nor an emoji of this space, which
// becomes :name: (3.28). <@channel> and <@here> stay; they address everybody in the copy as well.

// memberText is what the source space knows of a member a text mentions.
type memberText struct {
	name string
	// peer is the member of the other space this one stands for, nil for a member of the source space itself.
	peer *uuid.UUID
	// foreign: an external member of some third space, who is nobody in the other space.
	foreign bool
	// outside: the member does not belong to the conversation, and is mentioned by name only.
	outside bool
}

// channelText is what the source space knows of a channel a text names.
type channelText struct {
	name string
	// peer is the copy of the channel in the other space: set only for the shared conversation itself.
	peer *uuid.UUID
}

// tokenTexts is what the tokens of a text stand for in the space it was written in.
type tokenTexts struct {
	members  map[uuid.UUID]memberText
	groups   map[uuid.UUID]string
	channels map[uuid.UUID]channelText
	// emoji are the names of the emoji of the space the text shows.
	emoji map[uuid.UUID]string
}

// readTokenTexts reads what the tokens of a message of a shared conversation stand for, in its own space.
func readTokenTexts(ctx context.Context, scope *tenant.Scope, link dbgen.SharedConversation, message dbgen.Message) (tokenTexts, error) {
	spaceID := scope.Space.ID
	texts := tokenTexts{
		members: map[uuid.UUID]memberText{}, groups: map[uuid.UUID]string{}, channels: map[uuid.UUID]channelText{},
		emoji: map[uuid.UUID]string{},
	}
	named := mentionsIn(message.Body)
	if len(named.members) > 0 {
		refs, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: spaceID, Ids: named.members})
		if err != nil {
			return texts, fmt.Errorf("load mentioned members: %w", err)
		}
		inside, err := scope.Queries.ListMembersAmong(ctx, dbgen.ListMembersAmongParams{SpaceID: spaceID, ConversationID: message.ConversationID, Ids: named.members})
		if err != nil {
			return texts, fmt.Errorf("load which mentioned members belong to the conversation: %w", err)
		}
		for _, ref := range refs {
			texts.members[ref.ID] = memberText{name: ref.Name, foreign: ref.Kind == memberKindExternal, outside: !slices.Contains(inside, ref.ID)}
		}
		externals, err := scope.Queries.ListExternalMembersOf(ctx, dbgen.ListExternalMembersOfParams{SpaceID: spaceID, MemberIds: named.members})
		if err != nil {
			return texts, fmt.Errorf("load whom mentioned external members stand for: %w", err)
		}
		for _, external := range externals {
			if external.PeerSpaceID != link.PeerSpaceID {
				continue
			}
			text := texts.members[external.MemberID]
			text.peer, text.foreign = &external.PeerMemberID, false
			texts.members[external.MemberID] = text
		}
	}
	if len(named.groups) > 0 {
		refs, err := scope.Queries.ListGroupRefs(ctx, dbgen.ListGroupRefsParams{SpaceID: spaceID, Ids: named.groups})
		if err != nil {
			return texts, fmt.Errorf("load mentioned groups: %w", err)
		}
		for _, ref := range refs {
			texts.groups[ref.ID] = ref.Handle
		}
	}
	if ids := tokenIDs(customEmojiToken, message.Body); len(ids) > 0 {
		refs, err := customEmojiRefs(ctx, scope, []dbgen.Message{message}, nil)
		if err != nil {
			return texts, err
		}
		for _, ref := range refs[message.ID] {
			texts.emoji[ref.Id] = ref.Name
		}
	}
	for _, id := range tokenIDs(channelToken, message.Body) {
		conversation, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: spaceID, ID: id})
		if isNoRows(err) {
			continue
		}
		if err != nil {
			return texts, fmt.Errorf("load named channel: %w", err)
		}
		if !isChannel(conversation) {
			continue
		}
		text := channelText{name: *conversation.Name}
		if id == link.ConversationID {
			text.peer = &link.PeerConversationID
		}
		texts.channels[id] = text
	}
	return texts, nil
}

// resolveStandIns returns, for the members of the source space a text mentions, their stand-ins in this space: whoever
// has none is nobody here, and the copy names them as text.
func resolveStandIns(ctx context.Context, scope *tenant.Scope, sourceSpaceID uuid.UUID, texts tokenTexts) (map[uuid.UUID]uuid.UUID, error) {
	found := map[uuid.UUID]uuid.UUID{}
	for id, text := range texts.members {
		if text.peer != nil || text.foreign || text.outside {
			continue
		}
		standIn, err := findShadow(ctx, scope.Queries, scope.Space.ID, sourceSpaceID, id)
		if err != nil {
			return nil, err
		}
		if standIn != nil {
			found[id] = standIn.id
		}
	}
	return found, nil
}

// translateText rewrites the tokens of a text of the source space into what they mean in the other space. standIns
// are the stand-ins there of members of the source space. Names put in as text are someone else's words: a token
// they happen to form is broken, so that it mentions nobody (as Tokens does for workflows).
func translateText(body string, texts tokenTexts, standIns map[uuid.UUID]uuid.UUID) string {
	// A name of an emoji is lowercase letters, digits, - and _: it forms no token.
	body = customEmojiToken.ReplaceAllStringFunc(body, func(token string) string {
		if name, ok := texts.emoji[uuid.MustParse(token[2:len(token)-1])]; ok {
			return ":" + name + ":"
		}
		return token
	})
	var out strings.Builder
	var foreign [][2]int
	plain := func(text string) {
		start := out.Len()
		out.WriteString(text)
		foreign = append(foreign, [2]int{start, out.Len()})
	}
	last := 0
	for _, at := range anyToken.FindAllStringIndex(body, -1) {
		out.WriteString(body[last:at[0]])
		last = at[1]
		token := body[at[0]:at[1]]
		switch {
		case everyoneToken.MatchString(token):
			out.WriteString(token)
		case groupToken.MatchString(token):
			id := uuid.MustParse(groupToken.FindStringSubmatch(token)[1])
			if handle, ok := texts.groups[id]; ok {
				plain("@" + handle)
			} else {
				plain(token)
			}
		case channelToken.MatchString(token):
			id := uuid.MustParse(channelToken.FindStringSubmatch(token)[1])
			text, ok := texts.channels[id]
			switch {
			case ok && text.peer != nil:
				out.WriteString("<#" + text.peer.String() + ">")
			case ok:
				plain("#" + text.name)
			default:
				plain(token)
			}
		default:
			id := uuid.MustParse(memberToken.FindStringSubmatch(token)[1])
			text, ok := texts.members[id]
			standIn, hasStandIn := standIns[id]
			switch {
			case ok && text.outside:
				plain("@" + text.name)
			case ok && text.peer != nil:
				out.WriteString("<@" + text.peer.String() + ">")
			case ok && hasStandIn:
				out.WriteString("<@" + standIn.String() + ">")
			case ok:
				plain("@" + text.name)
			default:
				plain(token)
			}
		}
	}
	out.WriteString(body[last:])
	translated := out.String()
	if len(foreign) == 0 {
		return translated
	}
	tokens := Tokens(translated)
	for i := len(tokens) - 1; i >= 0; i-- {
		from, to := tokens[i][0], tokens[i][1]
		if slices.ContainsFunc(foreign, func(span [2]int) bool { return from < span[1] && span[0] < to }) {
			translated = translated[:from+1] + `\` + translated[from+1:]
		}
	}
	return translated
}
