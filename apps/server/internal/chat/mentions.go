package chat

import (
	"regexp"
	"slices"

	"github.com/google/uuid"
)

// In the text of a message a mention is the id of who is meant, so that a new name does not break what
// was written: <@member id>, <@channel> and <@here> for everybody in the conversation, <#conversation id>
// for a channel (docs/spezifikation.md 3.9). The server reads them wherever they stand, code or not: it
// does not interpret Markdown (3.7).
var (
	memberToken   = regexp.MustCompile(`<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)
	everyoneToken = regexp.MustCompile(`<@(?:channel|here)>`)
	channelToken  = regexp.MustCompile(`<#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)
)

// channelWide is the token that addresses everybody in a conversation, here or not; <@here> addresses
// only those who are connected. The difference shows in who is notified (docs/spezifikation.md 3.14).
const channelWide = "<@channel>"

// mentioned is whom a text names: members, each once and in the order they first appear, and whether it
// addresses everybody.
type mentioned struct {
	members  []uuid.UUID
	everyone bool
}

func mentionsIn(body string) mentioned {
	var found mentioned
	for _, match := range memberToken.FindAllStringSubmatch(body, -1) {
		id, err := uuid.Parse(match[1])
		if err == nil && !slices.Contains(found.members, id) {
			found.members = append(found.members, id)
		}
	}
	found.everyone = everyoneToken.MatchString(body)
	return found
}
