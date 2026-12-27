// Package urls is the one place that knows under which address the application is reachable. Spaces are
// meant to move to subdomains and customer domains later (docs/specification.md 5.13); until then every
// function here answers with the single public host.
package urls

import (
	"net/url"
	"path"
	"strconv"
	"strings"
)

type Public struct {
	base *url.URL
}

func New(base *url.URL) *Public {
	return &Public{base: base}
}

// Origin is scheme and host of the application as a browser reports it.
func (p *Public) Origin() string {
	return p.base.Scheme + "://" + p.base.Host
}

// AllowedOrigins lists the origins whose pages may send writing requests and open the WebSocket
// connection.
func (p *Public) AllowedOrigins() []string {
	return []string{p.Origin()}
}

func (p *Public) OriginAllowed(origin string) bool {
	for _, allowed := range p.AllowedOrigins() {
		if origin == allowed {
			return true
		}
	}
	return false
}

// Host is the host of the application with its port, if it has one: the host of a link into the desktop app
// (nacho://<host>/…, docs/specification.md 3.16).
func (p *Public) Host() string {
	return p.base.Host
}

// Hostname is the host of the application without a port, in lower case: what the passkeys of the installation belong to
// (docs/specification.md 5.3).
func (p *Public) Hostname() string {
	return strings.ToLower(p.base.Hostname())
}

// WebSocketOrigin is the origin of the WebSocket endpoint, for the connect-src of the content security
// policy.
func (p *Public) WebSocketOrigin() string {
	return "wss://" + p.base.Host
}

// Owns reports whether host is the application's or lies below it: a link there leads into the
// installation itself and gets no preview (docs/specification.md 3.20).
func (p *Public) Owns(host string) bool {
	own := p.Hostname()
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	return host == own || strings.HasSuffix(host, "."+own)
}

// Absolute turns a path of the application into a full URL, for redirects to and from identity providers and
// for links in e-mails.
func (p *Public) Absolute(path string) string {
	return p.Origin() + path
}

// The routes of the web client that the server links to. They are the only places where a path of the
// client is spelled out on the server (apps/web/src/routes).
const (
	invitationPrefix        = "/invitations/"
	channelInvitationPrefix = "/channel-invitations/"
	spacePrefix             = "/s/"
	conversationSegment     = "/c/"
	messageSegment          = "/m/"
)

// The pages of the built-in sign-in (docs/specification.md 5.3). A link in an email carries its secret in the
// fragment: the browser sends a fragment to no server, so it reaches no log and no Referer, and only the form of the
// page uses the link up.
const (
	SignInPath          = "/sign-in"
	RegisterPath        = "/register"
	ForgotPasswordPath  = "/forgot-password"
	createPasswordPath  = "/create-password"
	resetPasswordPath   = "/reset-password"
	confirmEmailPath    = "/confirm-email"
	ConfirmIdentityPath = "/confirm-identity"
)

// IdentityLink is the address in an email that links an identity of a provider to an account, or creates the
// account for it.
func (p *Public) IdentityLink(token string) string {
	return p.Absolute(ConfirmIdentityPath) + "#" + url.PathEscape(token)
}

// ConfirmEmailLink is the address in an email that confirms a new address of an account.
func (p *Public) ConfirmEmailLink(token string) string {
	return p.Absolute(confirmEmailPath) + "#" + url.PathEscape(token)
}

// PasswordLink is the address in an email that leads to setting a password: the first one at registration or for an
// account somebody else created (reset false), or a new one after it was forgotten (reset true).
func (p *Public) PasswordLink(token string, reset bool) string {
	path := createPasswordPath
	if reset {
		path = resetPasswordPath
	}
	return p.Absolute(path) + "#" + url.PathEscape(token)
}

// ForgotPassword is the address of the page that sends a link to reset the password.
func (p *Public) ForgotPassword() string {
	return p.Absolute(ForgotPasswordPath)
}

// SignIn is the address of the sign-in page.
func (p *Public) SignIn() string {
	return p.Absolute(SignInPath)
}

// Invitation is the address behind which somebody accepts the invitation with this token; it goes into
// e-mails and is what a link invitation hands out.
func (p *Public) Invitation(token string) string {
	return p.Absolute(invitationPrefix + url.PathEscape(token))
}

// ChannelInvitation is the address behind which an owner or admin of another space accepts the invitation into a
// shared channel with this token (docs/specification.md 3.27).
func (p *Public) ChannelInvitation(token string) string {
	return p.Absolute(channelInvitationPrefix + url.PathEscape(token))
}

// Space is the address of a space.
func (p *Public) Space(slug string) string {
	return p.Absolute(spacePrefix + url.PathEscape(slug))
}

// SpaceSettings is the address of the settings of a space.
func (p *Public) SpaceSettings(slug string) string {
	return p.Space(slug) + "/settings"
}

// Integrations is the address of the administration of a space's bots, where its event subscriptions are.
func (p *Public) Integrations(slug string) string {
	return p.Space(slug) + "/integrations"
}

// Imports is the address of the page where a space imports a Slack workspace, with the reports of its imports.
func (p *Public) Imports(slug string) string {
	return p.Space(slug) + "/imports"
}

// Conversation is the address of a conversation of a space.
func (p *Public) Conversation(slug, conversationID string) string {
	return p.Space(slug) + conversationSegment + url.PathEscape(conversationID)
}

// Message is the address of a message: the conversation it stands in, scrolled to it. It is what "copy
// link" hands out.
func (p *Public) Message(slug, conversationID, messageID string) string {
	return p.Conversation(slug, conversationID) + messageSegment + url.PathEscape(messageID)
}

// Place is what an address built by Space, Conversation or Message leads to; what it does not name is empty.
type Place struct {
	Slug, ConversationID, MessageID string
}

// Place reads such an address back, as a person copies it. ok is false for everything else, an address of another
// installation included.
func (p *Public) Place(link string) (place Place, ok bool) {
	u, err := url.Parse(link)
	if err != nil || !strings.EqualFold(u.Scheme+"://"+u.Host, p.Origin()) || !strings.HasPrefix(u.Path, spacePrefix) {
		return Place{}, false
	}
	parts := strings.Split(strings.TrimSuffix(strings.TrimPrefix(u.Path, spacePrefix), "/"), "/")
	place.Slug = parts[0]
	if len(parts) >= 3 && "/"+parts[1]+"/" == conversationSegment {
		place.ConversationID = parts[2]
	}
	if len(parts) == 5 && "/"+parts[3]+"/" == messageSegment {
		place.MessageID = parts[4]
	}
	named := len(parts) == 1 || (len(parts) == 3 && place.ConversationID != "") || (len(parts) == 5 && place.ConversationID != "" && place.MessageID != "")
	if place.Slug == "" || !named {
		return Place{}, false
	}
	return place, true
}

// FileContent is where a browser asks for the content of a file or its preview: a route of the API, given
// relative to the application, which checks who asks and sends the browser on to the object store.
func FileContent(spaceID, fileID string, thumbnail bool) string {
	address := "/api/v1/spaces/" + url.PathEscape(spaceID) + "/files/" + url.PathEscape(fileID) + "/content"
	if thumbnail {
		address += "?variant=thumbnail"
	}
	return address
}

// PreviewImage is where a browser asks for the picture of a link preview, like FileContent. picture names
// the picture, so that a browser keeps a new one apart from an old one at the same place.
func PreviewImage(spaceID, conversationID, messageID string, position int, picture string) string {
	return "/api/v1/spaces/" + url.PathEscape(spaceID) + "/conversations/" + url.PathEscape(conversationID) +
		"/messages/" + url.PathEscape(messageID) + "/previews/" + strconv.Itoa(position) + "/image?v=" + url.QueryEscape(picture)
}

// AccountAvatar, MemberAvatar and SpaceIcon are where a browser asks for a picture: routes of the API, given
// relative to the application, which check who asks. picture names the picture that counts at the moment;
// with it in the address a browser may keep what it gets, and a new picture has a new address.
func AccountAvatar(picture string) string {
	return "/api/v1/account/avatar?v=" + url.QueryEscape(picture)
}

func MemberAvatar(spaceID, memberID, picture string) string {
	return "/api/v1/spaces/" + url.PathEscape(spaceID) + "/members/" + url.PathEscape(memberID) + "/avatar?v=" + url.QueryEscape(picture)
}

func SpaceIcon(spaceID, picture string) string {
	return "/api/v1/spaces/" + url.PathEscape(spaceID) + "/icon?v=" + url.QueryEscape(picture)
}

// CustomEmojiImage is where a browser asks for the picture of an emoji of a space, like SpaceIcon.
func CustomEmojiImage(spaceID, emojiID, picture string) string {
	return "/api/v1/spaces/" + url.PathEscape(spaceID) + "/emoji/" + url.PathEscape(emojiID) + "/image?v=" + url.QueryEscape(picture)
}

// CustomEmojiAnimation is where a browser asks for the emoji as it moves; nil for one that is not animated. The
// animation comes and goes with the picture, whose version it shares.
func CustomEmojiAnimation(spaceID, emojiID, picture string, animated bool) *string {
	if !animated {
		return nil
	}
	address := "/api/v1/spaces/" + url.PathEscape(spaceID) + "/emoji/" + url.PathEscape(emojiID) + "/animation?v=" + url.QueryEscape(picture)
	return &address
}

// InvitationIcon and AccountInvitationIcon are where somebody who is invited asks for the icon of the space:
// no member yet, they do not get it from SpaceIcon. The one names the invitation by the token of its link,
// the other, for an invitation to the address of the account, by its id.
func InvitationIcon(token, picture string) string {
	return "/api/v1/invitations/" + url.PathEscape(token) + "/icon?v=" + url.QueryEscape(picture)
}

func AccountInvitationIcon(invitationID, picture string) string {
	return "/api/v1/account/invitations/" + url.PathEscape(invitationID) + "/icon?v=" + url.QueryEscape(picture)
}

// JoinableSpaceIcon is where somebody asks for the icon of a space that the domain of their address opens to them.
func JoinableSpaceIcon(spaceID, picture string) string {
	return "/api/v1/account/joinable-spaces/" + url.PathEscape(spaceID) + "/icon?v=" + url.QueryEscape(picture)
}

// PolicyReportsPath is where browsers report what the content security policy of a document blocked
// (docs/specification.md 4.4), as the header of the document names it.
const PolicyReportsPath = "/api/v1/csp-reports"

// PolicyReports is the address for the documents of build: the request of a browser does not say itself which one it
// is about.
func (p *Public) PolicyReports(build string) string {
	return p.Absolute(PolicyReportsPath) + "?build=" + url.QueryEscape(build)
}

// HooksPrefix is where the incoming webhooks are, outside /api/v1 and its session (docs/specification.md 3.23);
// HookPattern is the route of one of them, as the server mounts it, with the path values HookID and HookSecret.
const (
	HooksPrefix = "/hooks/"
	HookPattern = "POST " + HooksPrefix + "{" + HookID + "}/{" + HookSecret + "}"
	HookID      = "webhookId"
	HookSecret  = "secret"
)

// Hook is the address of an incoming webhook: whoever has it posts into its channel. It is shown once and goes into
// no log.
func (p *Public) Hook(webhookID, secret string) string {
	return p.Absolute(HooksPrefix + url.PathEscape(webhookID) + "/" + url.PathEscape(secret))
}

// CommandResponsePattern is the route of the address a custom command's service answers through later (responseUrl,
// docs/specification.md 3.10), under HooksPrefix like an incoming webhook, with the path values CommandResponseID
// and HookSecret.
const (
	CommandResponsePattern = "POST " + HooksPrefix + "commands/{" + CommandResponseID + "}/{" + HookSecret + "}"
	CommandResponseID      = "responseId"
)

// CommandResponse is the answer address of one call of a custom command. It goes to the command's service in the
// call and into no log.
func (p *Public) CommandResponse(responseID, secret string) string {
	return p.Absolute(HooksPrefix + "commands/" + url.PathEscape(responseID) + "/" + url.PathEscape(secret))
}

// WorkflowHookPattern is the route of the address of a workflow that starts from a webhook (docs/specification.md
// 3.25), under HooksPrefix like an incoming webhook, with the path values WorkflowHookID and HookSecret. The address
// belongs to the activation of the workflow in one channel.
const (
	WorkflowHookPattern = "POST " + HooksPrefix + "workflows/{" + WorkflowHookID + "}/{" + HookSecret + "}"
	WorkflowHookID      = "activationId"
)

// WorkflowHook is the address of the activation of a workflow that starts from a webhook: whoever has it starts the
// workflow in its channel. It is shown once and goes into no log.
func (p *Public) WorkflowHook(activationID, secret string) string {
	return p.Absolute(HooksPrefix + "workflows/" + url.PathEscape(activationID) + "/" + url.PathEscape(secret))
}

// MCPPath is the endpoint of connected applications (docs/specification.md 3.30), one for all Spaces and outside
// /api/v1 and its session. ResourceMetadataPath and AuthorizationMetadataPath are where an application reads how it
// gets a token for it: the paths RFC 9728 and RFC 8414 derive from the address of the endpoint and of the installation.
const (
	MCPPath                   = "/mcp"
	ResourceMetadataRootPath  = "/.well-known/oauth-protected-resource"
	ResourceMetadataPath      = ResourceMetadataRootPath + MCPPath
	AuthorizationMetadataPath = "/.well-known/oauth-authorization-server"
	// ConnectApplicationPath is the page of the web client that asks the person whether an application may be connected.
	ConnectApplicationPath = "/connect-application"
)

// MCP is the address of the endpoint of connected applications, and what their tokens hold for.
func (p *Public) MCP() string {
	return p.Absolute(MCPPath)
}

// InvitationToken returns the token if target is the page of an invitation, as Invitation builds it. The
// sign-in uses it to preset the invited address.
func InvitationToken(target string) (string, bool) {
	u, err := url.Parse(target)
	if err != nil || !strings.HasPrefix(u.Path, invitationPrefix) {
		return "", false
	}
	token := strings.TrimPrefix(u.Path, invitationPrefix)
	if token == "" || strings.Contains(token, "/") {
		return "", false
	}
	return token, true
}

// notPages are the paths under the public host that do not lead to a page of the web client. The desktop app keeps the
// same list for its links (apps/desktop/src-tauri/src/links.rs, NOT_PAGES).
var notPages = []string{"/auth/", "/api/", "/ws/", HooksPrefix, MCPPath + "/", "/.well-known/"}

// LocalPath returns target if it is a page of the application and fallback otherwise. A return address
// from a query parameter must never lead to another site.
func LocalPath(target, fallback string) string {
	if target == "" || !strings.HasPrefix(target, "/") || strings.HasPrefix(target, "//") || strings.Contains(target, "\\") {
		return fallback
	}
	u, err := url.Parse(target)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil {
		return fallback
	}
	// Browsers resolve dot segments before they follow a redirect, so the check uses the resolved path.
	resolved := path.Clean(u.Path) + "/"
	for _, prefix := range notPages {
		if strings.HasPrefix(resolved, prefix) {
			return fallback
		}
	}
	return target
}
