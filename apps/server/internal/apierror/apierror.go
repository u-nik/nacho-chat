// Package apierror is the only way an error leaves the backend: code, error, requestId, fields.
package apierror

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
)

// Code is a stable identifier that clients switch on. Every code is listed in x-error-codes of
// openapi/openapi.yaml; a test keeps both in step.
type Code string

const (
	CodeInternal        Code = "internal"
	CodeInvalidRequest  Code = "invalid_request"
	CodeNotFound        Code = "not_found"
	CodeOriginRejected  Code = "origin_rejected"
	CodeUnauthenticated Code = "unauthenticated"
)

// Codes lists every code the backend can answer with.
var Codes = []Code{
	CodeInternal, CodeInvalidRequest, CodeNotFound, CodeOriginRejected, CodeUnauthenticated,
}

type FieldError struct {
	Field string `json:"field"`
	Code  string `json:"code"`
}

type Error struct {
	Status  int
	Code    Code
	Message string
	Fields  []FieldError
}

func (e *Error) Error() string { return string(e.Code) + ": " + e.Message }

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

type body struct {
	Code      Code         `json:"code"`
	Error     string       `json:"error"`
	RequestID string       `json:"requestId"`
	Fields    []FieldError `json:"fields,omitempty"`
}

// Write answers with err in the uniform format. Anything that is not an *Error is internal: its message
// goes to the log under the request id, never into the response.
func Write(w http.ResponseWriter, r *http.Request, err error) {
	requestID := httpx.RequestID(r.Context())
	var apiErr *Error
	if !errors.As(err, &apiErr) {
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
	w.WriteHeader(apiErr.Status)
	if _, writeErr := w.Write(payload); writeErr != nil {
		slog.DebugContext(r.Context(), "write error response", "requestId", requestID, "error", writeErr)
	}
}
