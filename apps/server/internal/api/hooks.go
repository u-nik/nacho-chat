package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// The calls of incoming webhooks (docs/specification.md 3.23): POST /hooks/{webhookId}/{secret} with a JSON body,
// outside /api/v1 and its session. The address is the credential. The route therefore reads no cookie and no token,
// wants no CSRF header and no origin, answers no preflight and sets no cookie. Before anything here, the ingress
// limits what an IP address may send, as for the sign-in (7.1). The server reads the body within the bound of every
// request, checks the secret, brakes the calls of the webhook and posts as its bot. The address goes into no log:
// the log line of a request names the route pattern, never the path (httpx.Wrap).
//
// The later answers of a custom command's system (3.10) come in the same way: POST /hooks/commands/{responseId}/
// {secret}, the responseUrl of a call, valid for a short time and a few uses. The address is the credential here
// too; the post goes out as the command's bot with the checks of the person who ran it.
//
// A workflow that starts from a webhook (3.25) is called the same way: POST /hooks/workflows/{activationId}/{secret},
// the address of its activation in one channel. The body is one JSON object of strings, the variables of its trigger;
// the answer is 202 with the run it started.

// idempotencyHeader names a message for the caller: the same key again returns the message posted first.
const idempotencyHeader = "Idempotency-Key"

// Hooks is what the route of incoming webhooks needs of the service behind it (spaces.Service).
type Hooks interface {
	VerifyHook(ctx context.Context, webhookID, secret string) (spaces.Hook, error)
	PostThroughHook(ctx context.Context, hook spaces.Hook, post spaces.HookPost) (openapi.IncomingWebhookPosted, error)
	VerifyCommandResponse(ctx context.Context, responseID, secret string) (spaces.CommandResponse, error)
	PostCommandFollowUp(ctx context.Context, response spaces.CommandResponse, body openapi.CustomCommandFollowUp) (openapi.CustomCommandFollowUpPosted, error)
}

// WorkflowHooks is what the route of the addresses of workflows needs of the service behind it (workflows.Service).
type WorkflowHooks interface {
	VerifyHook(ctx context.Context, activationID, secret string) (workflows.Hook, error)
	StartFromHook(ctx context.Context, hook workflows.Hook, call workflows.HookCall) (openapi.WorkflowHookStarted, error)
}

// registerHooks mounts the routes of incoming webhooks, of the answers of custom commands and of the addresses of
// workflows on mux. Whatever else lies under /hooks/ answers not_found in the uniform format instead of falling through
// to the web client.
func registerHooks(mux *http.ServeMux, hooks Hooks, workflowHooks WorkflowHooks, limits Limits) {
	routes := http.NewServeMux()
	routes.Handle(urls.HookPattern, postThroughHook(hooks, limits))
	routes.Handle(urls.CommandResponsePattern, postFollowUp(hooks))
	routes.Handle(urls.WorkflowHookPattern, startFromHook(workflowHooks, limits))
	routes.HandleFunc(urls.HooksPrefix, func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, apierror.NotFound())
	})
	mux.Handle(urls.HooksPrefix, noPage(routes))
}

// errNotAnObject means a body that is valid JSON but no object.
var errNotAnObject = errors.New("the body is no JSON object")

// readHookBody reads one JSON object into post, and nothing after it.
func readHookBody(body io.Reader, post any) error {
	decoder := json.NewDecoder(body)
	var raw json.RawMessage
	if err := decoder.Decode(&raw); err != nil {
		return err
	}
	if trimmed := bytes.TrimSpace(raw); len(trimmed) == 0 || trimmed[0] != '{' {
		return errNotAnObject
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return errors.New("the body goes on after its object")
	}
	return json.Unmarshal(raw, post)
}

// postThroughHook answers a call of an incoming webhook: the format of the request first, then the secret, then the
// brake of the webhook, then sending with all its checks.
func postThroughHook(hooks Hooks, limits Limits) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		var post spaces.HookPost
		if err := readHookBody(r.Body, &post.Body); err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the body is no JSON object of at most 64 KiB with the fields of IncomingWebhookPost"))
			return
		}
		switch keys := r.Header.Values(idempotencyHeader); len(keys) {
		case 0:
		case 1:
			post.IdempotencyKey = &keys[0]
		default:
			apierror.Write(w, r, apierror.InvalidRequest("a call carries at most one Idempotency-Key"))
			return
		}
		hook, err := hooks.VerifyHook(r.Context(), r.PathValue(urls.HookID), r.PathValue(urls.HookSecret))
		if err != nil {
			apierror.Write(w, r, err)
			return
		}
		if limits != nil {
			if allowed, wait := limits.Allow(ratelimit.Webhooks, hook.ID().String()); !allowed {
				apierror.Write(w, r, apierror.RateLimited(wait))
				return
			}
		}
		posted, err := hooks.PostThroughHook(r.Context(), hook, post)
		if err != nil {
			apierror.Write(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if err := json.NewEncoder(w).Encode(posted); err != nil {
			slog.DebugContext(r.Context(), "write answer of webhook", "error", err)
		}
	})
}

// startFromHook answers a call of the address of a workflow: the format of the request first, then the secret, then
// the brake of the address, then the start with all its checks.
func startFromHook(hooks WorkflowHooks, limits Limits) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		var call workflows.HookCall
		if err := readHookBody(r.Body, &call.Body); err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the body is no JSON object of at most 64 KiB"))
			return
		}
		switch keys := r.Header.Values(idempotencyHeader); len(keys) {
		case 0:
		case 1:
			call.IdempotencyKey = &keys[0]
		default:
			apierror.Write(w, r, apierror.InvalidRequest("a call carries at most one Idempotency-Key"))
			return
		}
		hook, err := hooks.VerifyHook(r.Context(), r.PathValue(urls.WorkflowHookID), r.PathValue(urls.HookSecret))
		if err != nil {
			apierror.Write(w, r, err)
			return
		}
		if limits != nil {
			if allowed, wait := limits.Allow(ratelimit.WorkflowHooks, hook.ID().String()); !allowed {
				apierror.Write(w, r, apierror.RateLimited(wait))
				return
			}
		}
		started, err := hooks.StartFromHook(r.Context(), hook, call)
		if err != nil {
			apierror.Write(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusAccepted)
		if err := json.NewEncoder(w).Encode(started); err != nil {
			slog.DebugContext(r.Context(), "write answer of workflow address", "error", err)
		}
	})
}

// postFollowUp answers a later answer of a custom command's system: the format of the request first, then the
// secret, then sending with all its checks. The address takes only a few uses, so it needs no brake of its own.
func postFollowUp(hooks Hooks) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		var body openapi.CustomCommandFollowUp
		if err := readHookBody(r.Body, &body); err != nil {
			apierror.Write(w, r, apierror.InvalidRequest("the body is no JSON object of at most 64 KiB with the fields of CustomCommandFollowUp"))
			return
		}
		response, err := hooks.VerifyCommandResponse(r.Context(), r.PathValue(urls.CommandResponseID), r.PathValue(urls.HookSecret))
		if err != nil {
			apierror.Write(w, r, err)
			return
		}
		posted, err := hooks.PostCommandFollowUp(r.Context(), response, body)
		if err != nil {
			apierror.Write(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if err := json.NewEncoder(w).Encode(posted); err != nil {
			slog.DebugContext(r.Context(), "write answer of command", "error", err)
		}
	})
}
