package commands

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Custom commands of a space (docs/specification.md 3.10) are the one kind of command that does not call an entry
// point of another package for its action: it calls the address of the space's own system, outside of every
// transaction, and posts what that answers through internal/spaces. The call is signed with the command's secret,
// bounded in time and size, and follows no redirect.

const (
	// CommandTimeout bounds the whole call of a custom command; the person who ran it waits for it.
	CommandTimeout = 3 * time.Second
	// MaxCommandAnswer bounds the answer of a custom command's system.
	MaxCommandAnswer = 64 << 10
	// MaxCommandsAtOnce is how many calls of custom commands of one space run at the same time on one api pod.
	MaxCommandsAtOnce = 10

	// Headers of a call. The signature covers the time and the body (Sign).
	headerSignature = "X-Nacho-Signature"
	headerTimestamp = "X-Nacho-Timestamp"
	headerRequestID = "X-Nacho-Request-Id"
	signatureScheme = "v1"
)

// Caller makes the HTTP call of a custom command: outbound.Client, which checks where the call leads.
type Caller interface {
	Post(ctx context.Context, request outbound.PostRequest) (outbound.Answer, error)
}

// Builtin says whether a name belongs to a built-in command: a custom command cannot take it, and where it took
// it before an upgrade added the built-in one, the built-in one wins.
func Builtin(name string) bool {
	_, ok := find(name)
	return ok
}

// Sign returns the signature of a call: HMAC-SHA256 with the command's secret over "v1:", the time in Unix seconds,
// ":" and the body, in hexadecimal, behind "v1=". The receiver computes it again and rejects a call whose time is
// more than five minutes off.
func Sign(secret []byte, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(signatureScheme + ":" + strconv.FormatInt(timestamp, 10) + ":"))
	mac.Write(body)
	return signatureScheme + "=" + hex.EncodeToString(mac.Sum(nil))
}

// running counts the calls of custom commands per space on this pod. It is in memory: more pods allow more at
// once, and a restart forgets nothing that matters.
type running struct {
	mu      sync.Mutex
	counted map[uuid.UUID]int
}

// take reserves one call for a space; false if the space has MaxCommandsAtOnce calls running already.
func (r *running) take(spaceID uuid.UUID) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.counted == nil {
		r.counted = map[uuid.UUID]int{}
	}
	if r.counted[spaceID] >= MaxCommandsAtOnce {
		return false
	}
	r.counted[spaceID]++
	return true
}

// give ends a call that take reserved.
func (r *running) give(spaceID uuid.UUID) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.counted[spaceID]--
	if r.counted[spaceID] <= 0 {
		delete(r.counted, spaceID)
	}
}

// customs adds to the built-in commands the ones of the space that run, as the input offers them.
func (s *Service) customs(ctx context.Context, actor spaces.Actor, spaceID uuid.UUID) ([]openapi.Command, error) {
	if s.caller == nil {
		return nil, nil
	}
	offered, err := s.spaces.OfferedCommands(ctx, actor, spaceID)
	if err != nil {
		return nil, err
	}
	listed := make([]openapi.Command, 0, len(offered))
	for _, command := range offered {
		bot := command.Bot
		listed = append(listed, openapi.Command{
			Name: command.Name, Usage: command.Usage, Description: command.Description, Mentions: command.Mentions,
			Source: openapi.Custom, Bot: &bot,
		})
	}
	return listed, nil
}

// runCustom runs a custom command of the space: it gets the call ready, calls the command's system and answers
// with what that sent back. A name that no running command has is unknown_command, like any other.
func (s *Service) runCustom(ctx context.Context, actor spaces.Actor, spaceID uuid.UUID, conversation openapi.Conversation, name, args string, body openapi.CommandRun) (openapi.CommandResult, error) {
	if s.caller == nil {
		return openapi.CommandResult{}, apierror.UnknownCommand()
	}
	// The client ID names the message an answer may post, as for /me: without one, a repeated run would find the
	// first answer instead of posting the new one.
	if body.ClientId == uuid.Nil {
		return openapi.CommandResult{}, invalidField("clientId", apierror.FieldRequired)
	}
	call, err := s.spaces.PrepareCommandCall(ctx, actor, spaceID, conversation.Id, body.ThreadRootId, name)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	// Only a command that exists takes a place among those running: a mistyped name stays unknown_command.
	if !s.running.take(spaceID) {
		return openapi.CommandResult{}, apierror.RateLimited(time.Second)
	}
	defer s.running.give(spaceID)
	// As with a built-in command, mentions decides which of the two texts the command reads.
	text := args
	if !call.Mentions && body.PlainText != nil {
		typedName, typed, err := parse("plainText", *body.PlainText)
		if err != nil {
			return openapi.CommandResult{}, err
		}
		if typedName != name {
			return openapi.CommandResult{}, invalidField("plainText", apierror.FieldInvalid)
		}
		text = typed
	}
	answer, err := s.callCommand(ctx, spaceID, conversation.Id, body.ThreadRootId, call, text)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	result := openapi.CommandResult{Command: call.Name}
	switch answer.ResponseType {
	case openapi.CustomCommandAnswerResponseTypeEphemeral:
		mentions, err := s.chat.MentionedMembers(ctx, actor.Principal(), spaceID, *answer.Text)
		if err != nil {
			return openapi.CommandResult{}, err
		}
		result.Reply = &openapi.CommandReply{Body: *answer.Text, Mentions: mentions}
	case openapi.CustomCommandAnswerResponseTypeInChannel:
		message, err := s.spaces.PostCommandAnswer(ctx, actor, call, body.ClientId, *answer.Text)
		var refused *apierror.Error
		if errors.As(err, &refused) {
			// What the system answered is not what the person typed: a refusal of it is the command's failure.
			return openapi.CommandResult{}, apierror.CommandFailed("the answer of the command cannot be posted: " + string(refused.Code))
		}
		if err != nil {
			return openapi.CommandResult{}, err
		}
		result.Message = &message
	}
	return result, nil
}

// callCommand sends the call to the command's system and reads its answer. Every way it fails is command_failed,
// with what went wrong but never the address.
func (s *Service) callCommand(ctx context.Context, spaceID, conversationID uuid.UUID, threadRootID *uuid.UUID, call spaces.CommandCall, text string) (openapi.CustomCommandAnswer, error) {
	requestID, err := uuid.NewV7()
	if err != nil {
		return openapi.CustomCommandAnswer{}, err
	}
	payload := openapi.CustomCommandCall{
		RequestId: requestID, SpaceId: spaceID, ConversationId: conversationID, ThreadRootId: threadRootID,
		Command: call.Name, Text: text, ResponseUrl: call.ResponseURL, ResponseUrlExpiresAt: call.ResponseExpiresAt,
	}
	payload.Member.Id, payload.Member.Name = call.MemberID, call.MemberName
	encoded, err := json.Marshal(payload)
	if err != nil {
		return openapi.CustomCommandAnswer{}, fmt.Errorf("encode call: %w", err)
	}
	timestamp := s.now().Unix()
	header := http.Header{}
	header.Set("Content-Type", "application/json")
	header.Set("Accept", "application/json")
	header.Set(headerSignature, Sign(call.Secret, timestamp, encoded))
	header.Set(headerTimestamp, strconv.FormatInt(timestamp, 10))
	header.Set(headerRequestID, requestID.String())
	answer, err := s.caller.Post(ctx, outbound.PostRequest{
		Purpose: outbound.PurposeCustomCommand, URL: call.URL, Header: header, Body: encoded,
		Limit: MaxCommandAnswer, Timeout: CommandTimeout,
	})
	if err != nil {
		return openapi.CustomCommandAnswer{}, callFailure(err)
	}
	return readAnswer(answer.Body)
}

// callFailure says why a call brought no answer, in words for the person who ran the command.
func callFailure(err error) error {
	var status *outbound.StatusError
	switch {
	case errors.Is(err, outbound.ErrRefused):
		return apierror.CommandFailed("the address of the command may not be called")
	case errors.Is(err, outbound.ErrTimeout):
		return apierror.CommandFailed("the command did not answer in time")
	case errors.Is(err, outbound.ErrTooLarge):
		return apierror.CommandFailed("the answer of the command is too large")
	case errors.As(err, &status):
		return apierror.CommandFailed("the command answered with status " + strconv.Itoa(status.Status))
	default:
		return apierror.CommandFailed("the command cannot be reached")
	}
}

// readAnswer reads what a command's system answered: nothing is none, otherwise CustomCommandAnswer, whose text a
// reply or message needs. Fields it does not know are left aside.
func readAnswer(body []byte) (openapi.CustomCommandAnswer, error) {
	if len(bytes.TrimSpace(body)) == 0 {
		return openapi.CustomCommandAnswer{ResponseType: openapi.CustomCommandAnswerResponseTypeNone}, nil
	}
	var answer openapi.CustomCommandAnswer
	if err := json.Unmarshal(body, &answer); err != nil {
		return openapi.CustomCommandAnswer{}, apierror.CommandFailed("the answer of the command is no valid JSON")
	}
	if !answer.ResponseType.Valid() {
		return openapi.CustomCommandAnswer{}, apierror.CommandFailed("the answer of the command has no valid responseType")
	}
	if answer.ResponseType == openapi.CustomCommandAnswerResponseTypeNone {
		return openapi.CustomCommandAnswer{ResponseType: answer.ResponseType}, nil
	}
	if answer.Text == nil {
		return openapi.CustomCommandAnswer{}, apierror.CommandFailed("the answer of the command has no text")
	}
	fields := &validate.Fields{}
	text := fields.Text("text", *answer.Text, 1, chat.MaxMessageLength)
	if fields.Err() != nil {
		return openapi.CustomCommandAnswer{}, apierror.CommandFailed("the text of the command's answer is empty, too long or invalid")
	}
	answer.Text = &text
	return answer, nil
}
