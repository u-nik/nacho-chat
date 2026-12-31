// Package apierror is the only way an error leaves the backend: code, error, requestId, fields.
package apierror

import (
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
)

// Code is a stable identifier that clients switch on. Every code is listed in x-error-codes of
// openapi/openapi.yaml; a test keeps both in step.
type Code string

const (
	CodeAcknowledgementFinal     Code = "acknowledgement_final"
	CodeAcknowledgementNotAsked  Code = "acknowledgement_not_requested"
	CodeActionClosed             Code = "action_closed"
	CodeCallEnded                Code = "call_ended"
	CodeCallFull                 Code = "call_full"
	CodeCallsOff                 Code = "calls_off"
	CodeCaptchaFailed            Code = "captcha_failed"
	CodeChannelHasGuests         Code = "channel_has_guests"
	CodeChannelHasMembers        Code = "channel_has_members"
	CodeChallengeFailed          Code = "challenge_failed"
	CodeChannelNameTaken         Code = "channel_name_taken"
	CodeChannelShared            Code = "channel_shared"
	CodeCommandFailed            Code = "command_failed"
	CodeCommandNameTaken         Code = "command_name_taken"
	CodeConversationArchived     Code = "conversation_archived"
	CodeDefaultChannel           Code = "default_channel"
	CodeDomainTaken              Code = "domain_taken"
	CodeEmojiNameTaken           Code = "emoji_name_taken"
	CodeFileNotReleased          Code = "file_not_released"
	CodeForbidden                Code = "forbidden"
	CodeGroupHandleTaken         Code = "group_handle_taken"
	CodeImportMovedOn            Code = "import_moved_on"
	CodeImportRunning            Code = "import_running"
	CodeInsufficientScope        Code = "insufficient_scope"
	CodeIntegrationsOff          Code = "integrations_off"
	CodeInternal                 Code = "internal"
	CodeInvalidCredentials       Code = "invalid_credentials"
	CodeInvalidRequest           Code = "invalid_request"
	CodeInvitationGone           Code = "invitation_gone"
	CodeInvitationNotForYou      Code = "invitation_not_for_you"
	CodeLastOwner                Code = "last_owner"
	CodeLastWayIn                Code = "last_way_in"
	CodeLimitReached             Code = "limit_reached"
	CodeLinkInvalid              Code = "link_invalid"
	CodeLinkOtherBrowser         Code = "link_other_browser"
	CodeMainChannel              Code = "main_channel"
	CodeMemberDeactivated        Code = "member_deactivated"
	CodeMemberOfOtherSpace       Code = "member_of_other_space"
	CodeMembershipEnded          Code = "membership_ended"
	CodeMessageWouldBeEmpty      Code = "message_would_be_empty"
	CodeNameRequired             Code = "name_required"
	CodeNotFound                 Code = "not_found"
	CodeOpeningEnded             Code = "opening_ended"
	CodeOriginRejected           Code = "origin_rejected"
	CodePostingRestricted        Code = "posting_restricted"
	CodePreconditionFailed       Code = "precondition_failed"
	CodePreconditionRequired     Code = "precondition_required"
	CodeRateLimited              Code = "rate_limited"
	CodeReauthenticationRequired Code = "reauthentication_required"
	CodeRoleNameTaken            Code = "role_name_taken"
	CodeSignInExpired            Code = "sign_in_expired"
	CodeSlugTaken                Code = "slug_taken"
	CodeSpacePurgeStarted        Code = "space_purge_started"
	CodeStorageOccupied          Code = "storage_occupied"
	CodeTemporarilyUnavailable   Code = "temporarily_unavailable"
	CodeUnauthenticated          Code = "unauthenticated"
	CodeUnknownCommand           Code = "unknown_command"
	CodeUploadIncomplete         Code = "upload_incomplete"
	CodeWebhookRevoked           Code = "webhook_revoked"
	CodeWorkflowBotGone          Code = "workflow_bot_gone"
	CodeWorkflowDraft            Code = "workflow_draft"
	CodeWorkflowFailing          Code = "workflow_failing"
	CodeWorkflowNewerVersion     Code = "workflow_newer_version"
	CodeWorkflowNoAccess         Code = "workflow_no_access"
)

// Codes lists every code the backend can answer with.
var Codes = []Code{
	CodeAcknowledgementFinal, CodeAcknowledgementNotAsked, CodeActionClosed, CodeCallEnded, CodeCallFull, CodeCallsOff, CodeCaptchaFailed, CodeChallengeFailed, CodeChannelHasGuests, CodeChannelHasMembers, CodeChannelNameTaken, CodeChannelShared, CodeCommandFailed, CodeCommandNameTaken, CodeConversationArchived, CodeDefaultChannel, CodeDomainTaken, CodeEmojiNameTaken, CodeFileNotReleased, CodeForbidden,
	CodeGroupHandleTaken, CodeImportMovedOn, CodeImportRunning, CodeInsufficientScope, CodeIntegrationsOff, CodeInternal, CodeInvalidCredentials,
	CodeInvalidRequest, CodeInvitationGone, CodeInvitationNotForYou, CodeLastOwner, CodeLastWayIn, CodeLimitReached, CodeLinkInvalid, CodeLinkOtherBrowser,
	CodeMainChannel, CodeMemberDeactivated, CodeMemberOfOtherSpace, CodeMembershipEnded, CodeMessageWouldBeEmpty, CodeNameRequired, CodeNotFound, CodeOpeningEnded, CodeOriginRejected,
	CodePostingRestricted, CodePreconditionFailed, CodePreconditionRequired, CodeRateLimited, CodeReauthenticationRequired, CodeRoleNameTaken, CodeSignInExpired, CodeSlugTaken, CodeSpacePurgeStarted, CodeStorageOccupied, CodeTemporarilyUnavailable, CodeUnauthenticated, CodeUnknownCommand,
	CodeUploadIncomplete, CodeWebhookRevoked,
	CodeWorkflowBotGone, CodeWorkflowDraft, CodeWorkflowFailing, CodeWorkflowNewerVersion, CodeWorkflowNoAccess,
}

// Codes of a single field in Fields. They are part of the contract (FieldError in openapi/openapi.yaml).
const (
	FieldRequired   = "required"
	FieldTooShort   = "too_short"
	FieldTooLong    = "too_long"
	FieldInvalid    = "invalid"
	FieldReserved   = "reserved"
	FieldNotAllowed = "not_allowed"
	// Something else of the space has the name.
	FieldTaken = "taken"
	// A new password that is on a list of common ones, and one that follows a simple pattern (auth.CheckPassword).
	FieldTooCommon = "too_common"
	FieldTooSimple = "too_simple"
)

type FieldError struct {
	Field string `json:"field"`
	Code  string `json:"code"`
}

type Error struct {
	Status  int
	Code    Code
	Message string
	Fields  []FieldError
	// RetryAfter, when set, goes out as the header Retry-After, in whole seconds.
	RetryAfter time.Duration
}

func (e *Error) Error() string { return string(e.Code) + ": " + e.Message }

// InvalidCredentials answers a sign-in that signed nobody in (docs/specification.md 5.3): an unknown address, a wrong
// password, a locked account and a wrong code alike.
func InvalidCredentials() *Error {
	return &Error{Status: http.StatusUnauthorized, Code: CodeInvalidCredentials, Message: "address, password or code wrong"}
}

// ReauthenticationRequired answers a change of credentials of an account without a password whose sign-in is not
// fresh: the person signs in again first.
func ReauthenticationRequired() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeReauthenticationRequired, Message: "sign in again to change this"}
}

// SignInExpired answers the second step of a sign-in whose first step is over: the sign-in starts again.
func SignInExpired() *Error {
	return &Error{Status: http.StatusUnauthorized, Code: CodeSignInExpired, Message: "the sign-in has expired"}
}

// LinkInvalid answers a link from an email that is unknown, used, expired or meant for something else.
func LinkInvalid() *Error {
	return &Error{Status: http.StatusGone, Code: CodeLinkInvalid, Message: "the link is no longer valid"}
}

// LinkOtherBrowser answers a link of a sign-in through a provider that this browser may not confirm: another one began
// the sign-in, and nobody is signed in here to the account of the link. The link still holds.
func LinkOtherBrowser() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeLinkOtherBrowser, Message: "the sign-in began in another browser"}
}

// CaptchaFailed answers a registration whose captcha is missing, wrong, expired or used.
func CaptchaFailed() *Error {
	return &Error{Status: http.StatusBadRequest, Code: CodeCaptchaFailed, Message: "the captcha is not solved"}
}

func Unauthenticated() *Error {
	return &Error{Status: http.StatusUnauthorized, Code: CodeUnauthenticated, Message: "sign-in required"}
}

func OriginRejected() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeOriginRejected, Message: "origin or csrf header rejected"}
}

func NotFound() *Error {
	return &Error{Status: http.StatusNotFound, Code: CodeNotFound, Message: "not found"}
}

func InvalidRequest(message string) *Error {
	return &Error{Status: http.StatusBadRequest, Code: CodeInvalidRequest, Message: message}
}

// InvalidFields rejects a request body; fields says what is wrong with which field.
func InvalidFields(fields []FieldError) *Error {
	return &Error{Status: http.StatusBadRequest, Code: CodeInvalidRequest, Message: "fields are invalid", Fields: fields}
}

// Forbidden means the member exists but lacks the right. Somebody who is no member at all gets NotFound.
func Forbidden() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeForbidden, Message: "not allowed"}
}

// InsufficientScope answers a bot's token that lacks the scope the operation needs (docs/specification.md
// 3.22). Whether the operation would succeed with it is not asked.
func InsufficientScope(scope string) *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeInsufficientScope, Message: "the token lacks the scope " + scope}
}

// PreconditionRequired answers a change to a versioned record that came without If-Match.
func PreconditionRequired() *Error {
	return &Error{Status: http.StatusPreconditionRequired, Code: CodePreconditionRequired, Message: "If-Match is required"}
}

// PreconditionFailed answers a change that was based on a state somebody else has replaced since.
func PreconditionFailed() *Error {
	return &Error{Status: http.StatusPreconditionFailed, Code: CodePreconditionFailed, Message: "the record has changed"}
}

func SlugTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeSlugTaken, Message: "slug is taken"}
}

// SpacePurgeStarted answers what a deleted space no longer allows once worker has begun to remove it for good: bringing
// it back, and an export, which would be missing parts.
func SpacePurgeStarted() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeSpacePurgeStarted, Message: "the space is being removed for good"}
}

func ChannelNameTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeChannelNameTaken, Message: "another channel of the space has this name"}
}

// ChannelHasMembers answers an owner who wants to delete a private channel they do not belong to while
// somebody active in the space still belongs to it: such a channel is managed by its members.
func ChannelHasMembers() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeChannelHasMembers, Message: "an active member still belongs to the channel"}
}

func GroupHandleTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeGroupHandleTaken, Message: "another group of the space has this handle"}
}

func RoleNameTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeRoleNameTaken, Message: "another role of the space has this name"}
}

// DomainTaken: the space has this domain already.
func DomainTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeDomainTaken, Message: "the space has this domain already"}
}

// DefaultChannel answers what a default channel cannot be: archived, deleted or private.
func DefaultChannel() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeDefaultChannel, Message: "a default channel stays public and in use"}
}

// MainChannel answers what the main channel does not allow: nobody leaves it, and it stays the main
// channel until another one takes its place.
func MainChannel() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeMainChannel, Message: "everybody belongs to the main channel"}
}

// ChannelHasGuests answers making a channel the main channel while guests belong to it: nobody is a guest
// in the main channel.
func ChannelHasGuests() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeChannelHasGuests, Message: "guests belong to the channel"}
}

// ChannelShared answers what a channel shared with another Space does not allow: it is shared once at a time, and
// it is neither archived nor made a default or the main channel while the connection lasts (docs/specification.md
// 3.27).
func ChannelShared() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeChannelShared, Message: "the channel is shared with another space"}
}

// MemberOfOtherSpace answers adding a person to the copy of a shared channel who is an active member of the other
// Space as well: they take part there (docs/specification.md 3.27).
func MemberOfOtherSpace() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeMemberOfOtherSpace, Message: "the person takes part through the other space"}
}

// AcknowledgementNotRequested answers whoever acknowledges a message that does not ask for it (docs/specification.md
// 3.7).
func AcknowledgementNotRequested() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeAcknowledgementNotAsked, Message: "the message does not ask to be acknowledged"}
}

// AcknowledgementFinal answers whoever takes back that they acknowledged a message when the time for that is over.
func AcknowledgementFinal() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeAcknowledgementFinal, Message: "the acknowledgement can no longer be taken back"}
}

// ActionClosed answers a choice of buttons that take none any more: decided, expired or closed.
func ActionClosed() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeActionClosed, Message: "the buttons take no choice any more"}
}

// OpeningEnded answers whoever opens a self-deleting message after their time with it, or after its own end
// (docs/specification.md 3.7).
func OpeningEnded() *Error {
	return &Error{Status: http.StatusGone, Code: CodeOpeningEnded, Message: "the time to read the message is over"}
}

// ConversationArchived answers a change to an archived channel or to what is said in it.
func ConversationArchived() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeConversationArchived, Message: "the channel is archived"}
}

// PostingRestricted answers whoever writes in a channel in which only certain people may post and is none of them
// (docs/specification.md 3.5). It has a code of its own beside forbidden: whoever gets it belongs to the channel and goes on
// reading there.
func PostingRestricted() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodePostingRestricted, Message: "only certain people may post in the channel"}
}

// ImportRunning answers the start of an import in a space with one that has not ended (docs/specification.md 3.34).
func ImportRunning() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeImportRunning, Message: "another import of the space has not ended"}
}

// ImportMovedOn answers a step of an import that is not where the step belongs.
func ImportMovedOn() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeImportMovedOn, Message: "the import is in another state"}
}

// UploadIncomplete answers the confirmation of an upload whose content is not in the object store, or not
// all of it.
func UploadIncomplete() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeUploadIncomplete, Message: "the content of the file has not arrived"}
}

// FileNotReleased answers a request for the content of a file that is still being scanned or is blocked.
func FileNotReleased() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeFileNotReleased, Message: "the file is not released"}
}

// MessageWouldBeEmpty answers the removal of the last file of a message without text: a message keeps text
// or at least one file. What is left to do is to delete the message.
func MessageWouldBeEmpty() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeMessageWouldBeEmpty, Message: "the message would keep neither text nor a file"}
}

// WebhookRevoked answers the reissue of an incoming webhook that was revoked: revoking ends it for good.
func WebhookRevoked() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeWebhookRevoked, Message: "the webhook is revoked"}
}

// WorkflowInactive answers a workflow that does not run, with the reason as its code (docs/specification.md 3.25):
// a draft, switched off after failing, written by a later release, its bot removed from the space or no longer in the
// channel. The start of a run answers with each; publishing, saving a published workflow and switching one on answer a
// removed bot.
func WorkflowInactive(code Code) *Error {
	return &Error{Status: http.StatusConflict, Code: code, Message: "the workflow does not run"}
}

// TemporarilyUnavailable answers what this pod cannot do and another one may, after a while: the caller tries again.
func TemporarilyUnavailable(message string, after time.Duration) *Error {
	return &Error{Status: http.StatusServiceUnavailable, Code: CodeTemporarilyUnavailable, Message: message, RetryAfter: after}
}

// LastWayIn: unlinking the provider would leave the account no way to sign in (docs/specification.md 5.3).
func LastWayIn() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeLastWayIn, Message: "the account keeps at least one way to sign in"}
}

func LastOwner() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeLastOwner, Message: "a space keeps at least one owner"}
}

// UnknownCommand answers a slash command that does not exist. It is never stored as a message.
func UnknownCommand() *Error {
	return &Error{Status: http.StatusBadRequest, Code: CodeUnknownCommand, Message: "there is no such command"}
}

// CommandFailed answers a custom command whose call brought no answer the server understands: none in time, an
// address the guard refuses, a status other than 2xx, or a body that is no answer. message names which, never the
// address.
func CommandFailed(message string) *Error {
	return &Error{Status: http.StatusBadGateway, Code: CodeCommandFailed, Message: message}
}

// ChallengeFailed answers an event subscription whose address did not answer the challenge as it should: not in
// time, refused by the guard, with a status other than 2xx or without the value. message names which, never the
// address.
func ChallengeFailed(message string) *Error {
	return &Error{Status: http.StatusBadGateway, Code: CodeChallengeFailed, Message: message}
}

// IntegrationsOff answers what would call a system of a space where the installation switched outbound
// integrations off.
func IntegrationsOff() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeIntegrationsOff, Message: "the installation switched outbound integrations off"}
}

// EmojiNameTaken answers an emoji whose name another emoji of the space has that is not removed.
func EmojiNameTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeEmojiNameTaken, Message: "the space has an emoji of this name"}
}

// CallsOff answers a call where the installation has no media server.
func CallsOff() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeCallsOff, Message: "the installation has no calls"}
}

// CallEnded answers joining a call that has ended.
func CallEnded() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeCallEnded, Message: "the call has ended"}
}

// CallFull answers joining a call with as many people in it as the installation allows.
func CallFull() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeCallFull, Message: "the call is full"}
}

// CommandNameTaken answers a custom command whose name another one of the space has.
func CommandNameTaken() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeCommandNameTaken, Message: "the space has a command of this name"}
}

func LimitReached(message string) *Error {
	return &Error{Status: http.StatusTooManyRequests, Code: CodeLimitReached, Message: message}
}

// StorageOccupied answers a file for which the space has room in its quota but not in the object store: files deleted
// within the retention still lie there. Unlike with LimitReached, deleting more does not help, only waiting until the
// first of them are removed for good (docs/specification.md 3.11).
func StorageOccupied() *Error {
	return &Error{Status: http.StatusTooManyRequests, Code: CodeStorageOccupied, Message: "deleted files still occupy the storage of the space"}
}

// RateLimited answers an action that came too often in a short time; wait is how long until the next one
// would be allowed. Unlike limit_reached, waiting helps.
func RateLimited(wait time.Duration) *Error {
	return &Error{Status: http.StatusTooManyRequests, Code: CodeRateLimited, Message: "too many requests, wait a moment", RetryAfter: wait}
}

func InvitationGone() *Error {
	return &Error{Status: http.StatusGone, Code: CodeInvitationGone, Message: "invitation is no longer valid"}
}

func InvitationNotForYou() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeInvitationNotForYou, Message: "invitation is bound to another e-mail address"}
}

// NameRequired answers somebody who wants into a space before the account has a name: inside a space a
// person appears under it, and an empty name stands for an account that no longer exists.
func NameRequired() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeNameRequired, Message: "the account needs a name first"}
}

func MemberDeactivated() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeMemberDeactivated, Message: "membership in this space is deactivated"}
}

// MembershipEnded answers a former member who comes back with an invitation from before they were removed or
// left: only one made after that brings them back.
func MembershipEnded() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeMembershipEnded, Message: "membership in this space ended after the invitation was made"}
}

const (
	// statementCanceled is the SQLSTATE of a statement that PostgreSQL broke off, as it does at the statement timeout.
	statementCanceled = "57014"
	// lockNotAvailable is that of a statement that did not get a lock in time.
	lockNotAvailable = "55P03"
	// databaseRetryAfter is when the client may ask again: what held the lock, or the load, has passed by then or lasts.
	databaseRetryAfter = 2 * time.Second
)

// ranIntoLimit says whether err is a statement that took longer, or waited longer for a lock, than its role allows
// (docs/specification.md 5.5). Its transaction is rolled back, so the same call can succeed a moment later.
func ranIntoLimit(err error) bool {
	var refused *pgconn.PgError
	return errors.As(err, &refused) && (refused.Code == statementCanceled || refused.Code == lockNotAvailable)
}

type body struct {
	Code      Code         `json:"code"`
	Error     string       `json:"error"`
	RequestID string       `json:"requestId"`
	Fields    []FieldError `json:"fields,omitempty"`
}

// Write answers with err in the uniform format. Anything that is not an *Error is internal, or, where the database
// broke off a statement at its limit, temporarily unavailable: its message goes to the log under the request id, never
// into the response.
func Write(w http.ResponseWriter, r *http.Request, err error) {
	requestID := httpx.RequestID(r.Context())
	var apiErr *Error
	switch {
	case errors.As(err, &apiErr):
	case ranIntoLimit(err):
		slog.WarnContext(r.Context(), "request ran into a limit of the database", "requestId", requestID, "error", err)
		apiErr = TemporarilyUnavailable("this takes too long at the moment, try again shortly", databaseRetryAfter)
	default:
		slog.ErrorContext(r.Context(), "request failed", "requestId", requestID, "error", err)
		apiErr = &Error{Status: http.StatusInternalServerError, Code: CodeInternal, Message: "internal error"}
	}
	payload, marshalErr := json.Marshal(body{
		Code:      apiErr.Code,
		Error:     apiErr.Message,
		RequestID: requestID,
		Fields:    apiErr.Fields,
	})
	if marshalErr != nil {
		slog.ErrorContext(r.Context(), "encode error response", "requestId", requestID, "error", marshalErr)
		http.Error(w, `{"code":"internal","error":"internal error","requestId":""}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if apiErr.RetryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(apiErr.RetryAfter.Seconds()))))
	}
	w.WriteHeader(apiErr.Status)
	if _, writeErr := w.Write(payload); writeErr != nil {
		slog.DebugContext(r.Context(), "write error response", "requestId", requestID, "error", writeErr)
	}
}

// WriteInternal answers a request whose handler panicked (httpx.Wrap). The panic is in the log already.
func WriteInternal(w http.ResponseWriter, r *http.Request) {
	Write(w, r, &Error{Status: http.StatusInternalServerError, Code: CodeInternal, Message: "internal error"})
}
