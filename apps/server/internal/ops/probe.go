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

// probeTimeout bounds one address: an installation that takes longer to answer is not working.
const probeTimeout = 10 * time.Second

// Probe asks every address for an answer in the 2xx range, one after the other, and writes one line per address to
// out. It is what `helm test` runs (.infra/templates/tests/probe.yaml): the addresses are those of the installation
// itself, never one that comes from a member, so it does not go through internal/outbound. It stops at the first
// address that fails and returns why.
func Probe(ctx context.Context, client *http.Client, addresses []string, out io.Writer) error {
	if len(addresses) == 0 {
		return errors.New("probe: no address")
	}
	for _, address := range addresses {
		target, err := url.Parse(address)
		if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
			return fmt.Errorf("probe: %q is not an http or https address", address)
		}
		status, err := probeOne(ctx, client, target)
		if err != nil {
			return fmt.Errorf("probe: %s: %w", target.Redacted(), err)
		}
		if _, err := fmt.Fprintf(out, "ok %s %d\n", target.Redacted(), status); err != nil {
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
