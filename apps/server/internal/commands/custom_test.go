package commands

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
)

func TestTheSignatureCoversTimeAndBody(t *testing.T) {
	secret := []byte("s3cret")
	body := []byte(`{"command":"deploy"}`)
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("v1:1700000000:" + string(body)))
	want := "v1=" + hex.EncodeToString(mac.Sum(nil))
	if got := Sign(secret, 1700000000, body); got != want {
		t.Fatalf("Sign = %q, want %q", got, want)
	}
	if Sign(secret, 1700000001, body) == want {
		t.Error("another time signs alike")
	}
	if Sign(secret, 1700000000, []byte(`{"command":"deplo"}`)) == want {
		t.Error("another body signs alike")
	}
	if Sign([]byte("other"), 1700000000, body) == want {
		t.Error("another secret signs alike")
	}
}

func TestEveryBuiltInNameIsTaken(t *testing.T) {
	for _, known := range builtin {
		if !Builtin(known.name) {
			t.Errorf("Builtin(%q) = false", known.name)
		}
	}
	if Builtin("deploy") {
		t.Error(`Builtin("deploy") = true`)
	}
}

func failed(t *testing.T, err error) string {
	t.Helper()
	var refusal *apierror.Error
	if !errors.As(err, &refusal) || refusal.Code != apierror.CodeCommandFailed || refusal.Status != 502 {
		t.Fatalf("error = %v, want command_failed", err)
	}
	return refusal.Message
}

func TestTheAnswerOfACommandIsRead(t *testing.T) {
	for body, want := range map[string]openapi.CustomCommandAnswerResponseType{
		"":                                  openapi.CustomCommandAnswerResponseTypeNone,
		"  \n":                              openapi.CustomCommandAnswerResponseTypeNone,
		`{"responseType":"none"}`:           openapi.CustomCommandAnswerResponseTypeNone,
		`{"responseType":"none","text":""}`: openapi.CustomCommandAnswerResponseTypeNone,
		`{"responseType":"ephemeral","text":"hi"}`:                  openapi.CustomCommandAnswerResponseTypeEphemeral,
		`{"responseType":"in_channel","text":"hi"}`:                 openapi.CustomCommandAnswerResponseTypeInChannel,
		`{"responseType":"ephemeral","text":"hi","attachments":[]}`: openapi.CustomCommandAnswerResponseTypeEphemeral,
	} {
		answer, err := readAnswer([]byte(body))
		if err != nil || answer.ResponseType != want {
			t.Errorf("readAnswer(%q) = %v, %v; want %s", body, answer.ResponseType, err, want)
		}
	}
	for _, body := range []string{
		"no json",
		`{"responseType":"loud","text":"hi"}`,
		`{"text":"hi"}`,
		`{"responseType":"ephemeral"}`,
		`{"responseType":"in_channel","text":""}`,
		`{"responseType":"in_channel","text":"   "}`,
		fmt.Sprintf(`{"responseType":"in_channel","text":%q}`, strings.Repeat("a", 10001)),
		`["ephemeral"]`,
	} {
		if _, err := readAnswer([]byte(body)); err == nil {
			t.Errorf("readAnswer(%q) took it", body)
		} else {
			failed(t, err)
		}
	}
}

func TestAFailedCallNamesWhatWentWrongButNotTheAddress(t *testing.T) {
	for err, want := range map[error]string{
		outbound.ErrRefused:                        "may not be called",
		outbound.ErrTimeout:                        "in time",
		outbound.ErrTooLarge:                       "too large",
		&outbound.StatusError{Status: 500}:         "status 500",
		&outbound.StatusError{Status: 302}:         "status 302",
		fmt.Errorf("%w: dial", outbound.ErrFailed): "cannot be reached",
	} {
		if message := failed(t, callFailure(err)); !strings.Contains(message, want) {
			t.Errorf("callFailure(%v) = %q, want it to say %q", err, message, want)
		}
	}
}

func TestOneSpaceRunsAtMostTenCommandsAtOnce(t *testing.T) {
	var calls running
	space, other := uuid.New(), uuid.New()
	for i := range MaxCommandsAtOnce {
		if !calls.take(space) {
			t.Fatalf("call %d refused", i+1)
		}
	}
	if calls.take(space) {
		t.Fatal("an eleventh call at once was taken")
	}
	if !calls.take(other) {
		t.Fatal("another space waits for the first")
	}
	calls.give(space)
	if !calls.take(space) {
		t.Fatal("a call that ended did not free its place")
	}
	for range MaxCommandsAtOnce {
		calls.give(space)
	}
	calls.give(other)
	if len(calls.counted) != 0 {
		t.Errorf("counted = %v, want nothing once every call ended", calls.counted)
	}
}
