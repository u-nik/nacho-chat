package loadtest

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// api sends what the web client sends: the session cookie, and on writing requests the header and origin
// the server demands (5.13).
type api struct {
	http   *http.Client
	origin *url.URL
}

// errStatus is an answer that is not a success, with the code of the error the server named.
type errStatus struct {
	status int
	code   string
}

func (e *errStatus) Error() string { return fmt.Sprintf("status %d (%s)", e.status, e.code) }

// call sends one request as p and decodes the answer into out, if given. It returns how long the server
// took, up to the end of the body.
func (a *api) call(ctx context.Context, p *person, method, path string, body, out any) (time.Duration, error) {
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		payload = bytes.NewReader(encoded)
	}
	// path may carry a query; JoinPath would escape its question mark.
	ref, err := url.Parse(path)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, method, a.origin.ResolveReference(ref).String(), payload)
	if err != nil {
		return 0, err
	}
	req.AddCookie(&http.Cookie{Name: auth.SessionCookie, Value: p.token})
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet {
		req.Header.Set("X-Nacho-Csrf", "1")
		req.Header.Set("Origin", a.origin.String())
	}
	start := time.Now()
	resp, err := a.http.Do(req)
	if err != nil {
		return 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	elapsed := time.Since(start)
	if err != nil {
		return elapsed, err
	}
	if resp.StatusCode >= 300 {
		var problem struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(raw, &problem)
		return elapsed, &errStatus{status: resp.StatusCode, code: problem.Code}
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return elapsed, fmt.Errorf("%s %s: %w", method, path, err)
		}
	}
	return elapsed, nil
}

// connection is the WebSocket connection of one person, as the web client holds it.
type connection struct {
	conn *websocket.Conn
}

// connect opens the connection of p and waits for hello. Like the web client, it then says that somebody
// is at the browser and which conversation it has in front.
func connect(ctx context.Context, client *http.Client, origin *url.URL, p *person, spaceID, conversationID uuid.UUID) (*connection, error) {
	target := *origin
	target.Scheme = "wss"
	if origin.Scheme == "http" {
		target.Scheme = "ws"
	}
	target.Path = "/ws"
	header := http.Header{}
	header.Set("Origin", origin.String())
	header.Set("Cookie", (&http.Cookie{Name: auth.SessionCookie, Value: p.token}).String())
	conn, resp, err := websocket.Dial(ctx, target.String(), &websocket.DialOptions{HTTPClient: client, HTTPHeader: header})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		return nil, err
	}
	conn.SetReadLimit(1 << 20)
	c := &connection{conn: conn}
	var hello openapi.HelloEvent
	if err := c.read(ctx, &hello); err != nil {
		_ = conn.CloseNow()
		return nil, fmt.Errorf("no hello: %w", err)
	}
	if hello.Type != openapi.Hello {
		_ = conn.CloseNow()
		return nil, fmt.Errorf("first message is %q, not hello", hello.Type)
	}
	if err := c.write(ctx, openapi.ActivitySignal{Type: openapi.Activity}); err != nil {
		_ = conn.CloseNow()
		return nil, err
	}
	if err := c.write(ctx, openapi.FocusSignal{Type: openapi.Focus, SpaceId: &spaceID, ConversationId: &conversationID}); err != nil {
		_ = conn.CloseNow()
		return nil, err
	}
	return c, nil
}

func (c *connection) read(ctx context.Context, out any) error {
	_, raw, err := c.conn.Read(ctx)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

func (c *connection) write(ctx context.Context, signal any) error {
	raw, err := json.Marshal(signal)
	if err != nil {
		return err
	}
	return c.conn.Write(ctx, websocket.MessageText, raw)
}

// receive reads events until ctx ends or the connection breaks. It hands each new message to message and
// each notification to notification, with the time it arrived.
func (c *connection) receive(ctx context.Context, message func(clientID uuid.UUID, at time.Time), notification func(messageID uuid.UUID, at time.Time)) error {
	for {
		_, raw, err := c.conn.Read(ctx)
		at := time.Now()
		if err != nil {
			return err
		}
		// The fields of both events this test waits for; the type says which.
		var event struct {
			Type      string          `json:"type"`
			Message   openapi.Message `json:"message"`
			MessageID uuid.UUID       `json:"messageId"`
		}
		if json.Unmarshal(raw, &event) != nil {
			continue
		}
		switch event.Type {
		case string(openapi.MessageCreated):
			message(event.Message.ClientId, at)
		case string(openapi.NotificationCreated):
			notification(event.MessageID, at)
		}
	}
}

func (c *connection) close() { _ = c.conn.Close(websocket.StatusNormalClosure, "") }
