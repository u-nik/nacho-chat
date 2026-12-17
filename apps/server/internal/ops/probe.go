package ops

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

const (
	// probeTimeout bounds one attempt: an installation that takes longer to answer is not working.
	probeTimeout = 10 * time.Second
	// probePatience is how long after the start an address that fails is asked again, every probePause. A
	// NetworkPolicy controller may let a new pod through only seconds after it started (kube-router in k3s).
	probePatience = 30 * time.Second
	probePause    = 2 * time.Second
)

// Probe asks every address for an answer in the 2xx range, one after the other, and writes one line per address to
// out. It is what `helm test` runs (.infra/templates/tests/probe.yaml): the addresses are those of the installation
// itself, never one that comes from a member, so it does not go through internal/outbound. An address that fails is
// asked again until probePatience has passed since the start; then Probe stops there and returns why.
func Probe(ctx context.Context, client *http.Client, addresses []string, out io.Writer) error {
	return probe(ctx, client, addresses, out, probePatience, probePause)
}

func probe(ctx context.Context, client *http.Client, addresses []string, out io.Writer, patience, pause time.Duration) error {
	if len(addresses) == 0 {
		return errors.New("probe: no address")
	}
	deadline := time.Now().Add(patience)
	for i, address := range addresses {
		// The address may carry a login: output and errors name it without, or by its position if it cannot be read.
		target, err := url.Parse(address)
		if err != nil {
			return fmt.Errorf("probe: address %d is not an address", i+1)
		}
		shown := *target
		shown.User = nil
		if (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
			return fmt.Errorf("probe: %s is not an http or https address", shown.String())
		}
		status, err := probeOne(ctx, client, target)
		for err != nil && time.Now().Add(pause).Before(deadline) {
			if _, werr := fmt.Fprintf(out, "waiting for %s: %v\n", shown.String(), err); werr != nil {
				return fmt.Errorf("probe: %w", werr)
			}
			select {
			case <-ctx.Done():
				return fmt.Errorf("probe: %s: %w", shown.String(), ctx.Err())
			case <-time.After(pause):
			}
			status, err = probeOne(ctx, client, target)
		}
		if err != nil {
			return fmt.Errorf("probe: %s: %w", shown.String(), err)
		}
		if _, err := fmt.Fprintf(out, "ok %s %d\n", shown.String(), status); err != nil {
			return fmt.Errorf("probe: %w", err)
		}
	}
	return nil
}

func probeOne(ctx context.Context, client *http.Client, target *url.URL) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return 0, err
	}
	response, err := client.Do(request)
	if err != nil {
		// The caller names the address; *url.Error would repeat it, with the user name of a login.
		var urlErr *url.Error
		if errors.As(err, &urlErr) {
			return 0, urlErr.Err
		}
		return 0, err
	}
	defer func() { _ = response.Body.Close() }()
	// Read a little, so that the connection is not cut while the server still writes; the content does not matter.
	if _, err := io.Copy(io.Discard, io.LimitReader(response.Body, 64<<10)); err != nil {
		return 0, fmt.Errorf("reading the answer: %w", err)
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return 0, fmt.Errorf("status %d", response.StatusCode)
	}
	return response.StatusCode, nil
}
