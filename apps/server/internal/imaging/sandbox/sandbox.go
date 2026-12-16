// Package sandbox decodes the images whose header does not bound what decoding takes (imaging.ErrUnbounded)
// in a process of its own: the same binary, started by worker as `nacho thumbnail`. The child reads the
// image from standard input and writes its preview to standard output; it limits its own memory, and
// worker ends it after a time limit. Whatever an image costs, it costs the child, never worker
// (docs/specification.md 3.11, 5.9).
package sandbox

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
)

const (
	// Memory is what the child of a pod of the worker role may take besides what it holds when it starts:
	// its address space grows by at most this much, and its runtime keeps below three quarters of it. The
	// chart counts it into the pod's memory (.infra/values.yaml).
	Memory = 256 << 20
	// TimeLimit is how long the child may take, from its start to its preview.
	TimeLimit = 30 * time.Second

	// A preview fits into the box it was made for, a JPEG or a PNG of 720 × 540 pixels: even one that does
	// not compress takes less than 2 MB.
	maxOutput = 4 << 20
	// What the child says on standard error is kept only to tell why it ended.
	maxDiagnosis = 4 << 10
	// How long Wait waits for the pipes once the child has ended.
	waitDelay = time.Second

	// The exit codes of the child besides 0. 2 is the runtime's own, for a crash and for memory it could
	// not get.
	exitNotAnImage = 3
	exitUnusable   = 4
)

// Limits bound one run of the child.
type Limits struct {
	// Memory is what the child may take besides what it holds when it starts.
	Memory int64
	// Time is how long it may take.
	Time time.Duration
}

// Sandbox starts the child, one at a time.
type Sandbox struct {
	command string
	args    []string
	limits  Limits
	// turn is held by the run of the child that is under way: a pod runs one at a time, so that its memory
	// counts once into what the pod needs.
	turn chan struct{}
}

// New prepares the child: command with args, to which the sandbox adds the size of the preview and the
// memory limit. In worker, that is the binary itself with "thumbnail".
func New(limits Limits, command string, args ...string) *Sandbox {
	return &Sandbox{command: command, args: args, limits: limits, turn: make(chan struct{}, 1)}
}

// MakePreview makes the preview of a WebP in the child, as imaging.MakeWebPPreview does it. An image the
// child could not read is imaging.ErrNotAnImage; one that took more memory or time than the limits allow
// is imaging.ErrTooLarge. Neither is worth trying again. Any other error is the sandbox's own: the child
// did not start or confine itself, something outside ended it, or the context ended.
func (s *Sandbox) MakePreview(ctx context.Context, data []byte, maxWidth, maxHeight int) (imaging.Preview, error) {
	select {
	case s.turn <- struct{}{}:
	case <-ctx.Done():
		return imaging.Preview{}, ctx.Err()
	}
	defer func() { <-s.turn }()
	preview, err := s.run(ctx, data, maxWidth, maxHeight)
	if err != nil {
		return imaging.Preview{}, err
	}
	return imaging.ReadPreview(data, preview, maxWidth, maxHeight)
}

// run starts the child with the image and returns what it wrote.
func (s *Sandbox) run(ctx context.Context, data []byte, maxWidth, maxHeight int) ([]byte, error) {
	limited, cancel := context.WithTimeout(ctx, s.limits.Time)
	defer cancel()
	args := append(slices.Clone(s.args),
		"-width", strconv.Itoa(maxWidth), "-height", strconv.Itoa(maxHeight),
		"-memory", strconv.FormatInt(s.limits.Memory, 10))
	cmd := exec.CommandContext(limited, s.command, args...)
	// Nothing of worker's environment, whose secrets stay with it; only the runtime's memory limit.
	cmd.Env = []string{"GOMEMLIMIT=" + strconv.FormatInt(s.limits.Memory/4*3, 10)}
	cmd.Stdin = bytes.NewReader(data)
	stdout := &capped{limit: maxOutput}
	stderr := &capped{limit: maxDiagnosis, drop: true}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	cmd.WaitDelay = waitDelay
	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		return stdout.Bytes(), nil
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case limited.Err() != nil:
		return nil, fmt.Errorf("%w: decoding took longer than %s", imaging.ErrTooLarge, s.limits.Time)
	case stdout.over:
		return nil, fmt.Errorf("%w: the decoder wrote more than %d bytes", imaging.ErrNotAnImage, maxOutput)
	case errors.As(err, &exit):
		return nil, failure(exit, stderr.Bytes())
	}
	return nil, fmt.Errorf("run the decoder: %w", err)
}

// failure tells why the child ended without a preview.
func failure(exit *exec.ExitError, stderr []byte) error {
	switch {
	case bytes.Contains(stderr, []byte("out of memory")):
		return fmt.Errorf("%w: the decoder ran out of its memory", imaging.ErrTooLarge)
	case exit.ExitCode() == exitNotAnImage:
		return imaging.ErrNotAnImage
	case exit.ExitCode() == exitUnusable:
		line, _, _ := bytes.Cut(stderr, []byte("\n"))
		return fmt.Errorf("the decoder did not start: %s", line)
	case exit.ExitCode() < 0:
		// Ended by a signal, not by its own limits: by the kernel when the pod runs short of memory. That
		// says nothing about the image, so the job tries again.
		return fmt.Errorf("the decoder was ended (%s)", exit.ProcessState)
	}
	return fmt.Errorf("%w: the decoder failed (%s)", imaging.ErrNotAnImage, exit.ProcessState)
}

// errTooMuch stops the copy of what the child writes beyond its limit.
var errTooMuch = errors.New("sandbox: the child wrote too much")

// capped keeps what the child writes, up to limit bytes. Beyond that it notes over and refuses the rest,
// or with drop takes it without keeping it. Write is its only way in: an embedded bytes.Buffer would bring
// ReadFrom along, which io.Copy prefers to Write, and so past the limit.
type capped struct {
	kept  bytes.Buffer
	limit int
	drop  bool
	over  bool
}

func (c *capped) Write(p []byte) (int, error) {
	room := c.limit - c.kept.Len()
	if len(p) <= room {
		return c.kept.Write(p)
	}
	c.over = true
	c.kept.Write(p[:max(room, 0)])
	if c.drop {
		return len(p), nil
	}
	return 0, errTooMuch
}

// Bytes is what capped kept.
func (c *capped) Bytes() []byte {
	return c.kept.Bytes()
}
