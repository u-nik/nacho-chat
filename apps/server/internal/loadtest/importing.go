package loadtest

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The made-up workspace of Config.Import.
const (
	importPeople     = 200
	importChannels   = 100
	importMessageDay = 100
	// importCheck is how long the server may take to read the export before anything is written.
	importCheck = 10 * time.Minute
)

// slackExport returns the export of a workspace with so many messages, as Slack writes one (docs/specification.md 3.34):
// the same number in every channel, a hundred a day, a third of them replies and a tenth with a reaction.
func slackExport(messages int) ([]byte, error) {
	var packed bytes.Buffer
	archive := zip.NewWriter(&packed)
	put := func(name string, value any) error {
		file, err := archive.Create(name)
		if err != nil {
			return err
		}
		return json.NewEncoder(file).Encode(value)
	}
	type object = map[string]any
	users, channels := make([]object, importPeople), make([]object, importChannels)
	for i := range users {
		users[i] = object{"id": fmt.Sprintf("U%04d", i), "name": fmt.Sprintf("person%d", i), "profile": object{"real_name": fmt.Sprintf("Person %d", i)}}
	}
	for i := range channels {
		channels[i] = object{"id": fmt.Sprintf("C%04d", i), "name": fmt.Sprintf("load-%d", i), "created": 1500000000}
	}
	if err := errors.Join(put("users.json", users), put("channels.json", channels)); err != nil {
		return nil, err
	}
	for channel := range channels {
		left := messages / importChannels
		if channel < messages%importChannels {
			left++
		}
		for day := time.Date(2018, 1, 1, 8, 0, 0, 0, time.UTC); left > 0; day = day.AddDate(0, 0, 1) {
			said := make([]object, min(left, importMessageDay))
			left -= len(said)
			for i := range said {
				at := func(i int) string { return fmt.Sprintf("%d.%06d", day.Unix()+int64(i*60), channel) }
				said[i] = object{
					"type": "message", "user": fmt.Sprintf("U%04d", (i*7+day.YearDay()+channel)%importPeople), "ts": at(i),
					"text": fmt.Sprintf("Message *%d* of the day, with a <https://example.com/%d|link> for <@U%04d> and some words more, so that it is as long as usual", i, i, i),
				}
				if i%3 == 1 {
					said[i]["thread_ts"] = at(i - 1)
				}
				if i%10 == 0 {
					said[i]["reactions"] = []object{{"name": "+1", "users": []string{"U0001", "U0002"}, "count": 2}}
				}
			}
			if err := put(fmt.Sprintf("load-%d/%s.json", channel, day.Format(time.DateOnly)), said); err != nil {
				return nil, err
			}
		}
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	return packed.Bytes(), nil
}

// startImport imports so many messages into a space, as its owner does in the browser, and returns once they are being
// written. stillWriting then says whether they are.
func startImport(ctx context.Context, client *api, owner *person, spaceID uuid.UUID, messages int) (stillWriting func() error, err error) {
	export, err := slackExport(messages)
	if err != nil {
		return nil, fmt.Errorf("make export: %w", err)
	}
	base := "/api/v1/spaces/" + spaceID.String() + "/imports"
	var created openapi.SpaceImportUpload
	if _, err := client.call(ctx, owner, http.MethodPost, base, openapi.SpaceImportCreate{Name: "load.zip", Size: int64(len(export))}, &created); err != nil {
		return nil, fmt.Errorf("register import: %w", err)
	}
	if err := upload(ctx, client.http, created.Upload, export); err != nil {
		return nil, fmt.Errorf("upload export: %w", err)
	}
	one := base + "/" + created.Import.Id.String()
	current := created.Import
	if _, err := client.call(ctx, owner, http.MethodPut, one+"/completion", nil, &current); err != nil {
		return nil, fmt.Errorf("confirm upload: %w", err)
	}
	for deadline := time.Now().Add(importCheck); current.Status != openapi.SpaceImportReady; {
		if current.Status != openapi.SpaceImportChecking || time.Now().After(deadline) {
			return nil, fmt.Errorf("the import is %s instead of ready", current.Status)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Second):
		}
		if _, err := client.call(ctx, owner, http.MethodGet, one, nil, &current); err != nil {
			return nil, fmt.Errorf("read import: %w", err)
		}
	}
	var channels openapi.ImportChannelList
	if _, err := client.call(ctx, owner, http.MethodGet, one+fmt.Sprintf("/channels?limit=%d", importChannels), nil, &channels); err != nil {
		return nil, fmt.Errorf("read channels of import: %w", err)
	}
	var selection openapi.SpaceImportSelection
	for _, channel := range channels.Items {
		selection.Channels = append(selection.Channels, openapi.ImportChannelChoice{Id: channel.Id, Name: channel.Name})
	}
	if _, err := client.call(ctx, owner, http.MethodPut, one+"/selection", selection, nil); err != nil {
		return nil, fmt.Errorf("start import: %w", err)
	}
	return func() error {
		var now openapi.SpaceImport
		if _, err := client.call(ctx, owner, http.MethodGet, one, nil, &now); err != nil {
			return fmt.Errorf("read import: %w", err)
		}
		if now.Status != openapi.SpaceImportImporting {
			return fmt.Errorf("the import was %s before the load ended: what was measured is not next to one", now.Status)
		}
		return nil
	}, nil
}

func upload(ctx context.Context, client *http.Client, target openapi.UploadTarget, content []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target.Url, bytes.NewReader(content))
	if err != nil {
		return err
	}
	for name, value := range target.Headers {
		req.Header.Set(name, value)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusOK {
		return &errStatus{status: resp.StatusCode}
	}
	return nil
}
