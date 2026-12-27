package loadtest

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
)

func TestTheExportOfTheLoadIsOne(t *testing.T) {
	const want = 12_345
	export, err := slackExport(want)
	if err != nil {
		t.Fatal(err)
	}
	archive, err := slack.Open(bytes.NewReader(export), int64(len(export)), slack.DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	var channels []slack.Channel
	unreadable, err := archive.Channels(func(channel slack.Channel) error {
		channels = append(channels, channel)
		return nil
	})
	if err != nil || len(channels) != importChannels || unreadable != 0 {
		t.Fatalf("%d channels, %d unreadable (%v)", len(channels), unreadable, err)
	}
	messages := 0
	for _, channel := range channels {
		for _, file := range archive.Days(channel) {
			day, err := archive.Messages(file, time.Now())
			if err != nil || day.Unreadable != 0 || day.LeftOut != 0 {
				t.Fatalf("%s of %s: %d unreadable, %d left out (%v)", file.Day, channel.Folder, day.Unreadable, day.LeftOut, err)
			}
			messages += len(day.Entries)
		}
	}
	if messages != want {
		t.Errorf("%d messages, want %d", messages, want)
	}
}

// The import takes the way of the browser: register, upload, confirm, wait, choose everything.
func TestAnImportIsStarted(t *testing.T) {
	spaceID, importID := uuid.New(), uuid.New()
	base := "/api/v1/spaces/" + spaceID.String() + "/imports"
	one := base + "/" + importID.String()
	var calls []string
	var size int64
	mux := http.NewServeMux()
	var server *httptest.Server
	answer := func(status openapi.SpaceImportStatus) func(w http.ResponseWriter, r *http.Request) {
		return func(w http.ResponseWriter, r *http.Request) {
			calls = append(calls, r.Method+" "+strings.TrimPrefix(r.URL.Path, base))
			_ = json.NewEncoder(w).Encode(openapi.SpaceImport{Id: importID, Status: status})
		}
	}
	mux.HandleFunc("POST "+base, func(w http.ResponseWriter, r *http.Request) {
		var body openapi.SpaceImportCreate
		_ = json.NewDecoder(r.Body).Decode(&body)
		size = body.Size
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(openapi.SpaceImportUpload{
			Import: openapi.SpaceImport{Id: importID, Status: openapi.SpaceImportUploading},
			Upload: openapi.UploadTarget{Url: server.URL + "/archive", Headers: map[string]string{"If-None-Match": "*"}},
		})
	})
	mux.HandleFunc("PUT /archive", func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, "PUT archive")
		if sent, _ := io.Copy(io.Discard, r.Body); sent != size || r.Header.Get("If-None-Match") != "*" {
			w.WriteHeader(http.StatusForbidden)
		}
	})
	mux.HandleFunc("PUT "+one+"/completion", answer(openapi.SpaceImportChecking))
	state := openapi.SpaceImportReady
	mux.HandleFunc("GET "+one, func(w http.ResponseWriter, r *http.Request) { answer(state)(w, r) })
	mux.HandleFunc("GET "+one+"/channels", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(openapi.ImportChannelList{Items: []openapi.ImportChannel{{Id: "C1", Name: "a"}, {Id: "C2", Name: "b"}}})
	})
	var selection openapi.SpaceImportSelection
	mux.HandleFunc("PUT "+one+"/selection", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&selection)
		answer(openapi.SpaceImportImporting)(w, r)
	})
	server = httptest.NewServer(mux)
	defer server.Close()
	origin, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	stillWriting, err := startImport(t.Context(), &api{http: server.Client(), origin: origin}, &person{}, spaceID, 100)
	if err != nil {
		t.Fatal(err)
	}
	id := "/" + importID.String()
	if want := []string{"PUT archive", "PUT " + id + "/completion", "GET " + id, "PUT " + id + "/selection"}; !slices.Equal(calls, want) {
		t.Errorf("calls = %v, want %v", calls, want)
	}
	if len(selection.Channels) != 2 || selection.Channels[1].Name != "b" {
		t.Errorf("chosen are %+v", selection.Channels)
	}
	// A run that outlasts its import has measured something else.
	state = openapi.SpaceImportImporting
	if err := stillWriting(); err != nil {
		t.Error(err)
	}
	state = openapi.SpaceImportDone
	if err := stillWriting(); err == nil {
		t.Error("nobody hears that the import has ended")
	}
}
