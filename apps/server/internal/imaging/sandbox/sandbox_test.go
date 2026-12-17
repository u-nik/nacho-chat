package sandbox

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
)

// The test binary is the child as well, as the server's binary is in worker: started with "thumbnail", it
// serves, and with the other words it misbehaves in one way each.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "thumbnail":
			os.Exit(Serve(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
		case "sleep":
			time.Sleep(time.Minute)
			os.Exit(0)
		case "hold":
			time.Sleep(300 * time.Millisecond)
			os.Exit(0)
		case "environment":
			fmt.Print(strings.Join(os.Environ(), "\n"))
			os.Exit(0)
		case "flood":
			_, _ = os.Stdout.Write(make([]byte, 2*maxOutput))
			os.Exit(0)
		case "chatter":
			_, _ = os.Stderr.WriteString(strings.Repeat("x", 4*maxDiagnosis))
			os.Exit(exitUnusable)
		case "crash":
			panic("the decoder broke")
		case "killed":
			_ = syscall.Kill(os.Getpid(), syscall.SIGKILL)
			time.Sleep(time.Minute)
			os.Exit(0)
		case "confined":
			if err := confine(Memory); err != nil {
				fmt.Fprint(os.Stderr, err)
				os.Exit(exitUnusable)
			}
			adjustment, err := os.ReadFile("/proc/self/oom_score_adj")
			if err != nil {
				fmt.Fprint(os.Stderr, err)
				os.Exit(1)
			}
			fmt.Print(strings.TrimSpace(string(adjustment)))
			os.Exit(0)
		}
	}
	os.Exit(m.Run())
}

var production = Limits{Memory: Memory, Time: TimeLimit}

// raceDetector says whether the test binary, and so the child it starts, is built with the race detector.
var raceDetector bool

// limitsMemory skips a test of where the child's memory ends where the child does not show it: outside
// Linux, which alone limits its address space, and with the race detector, whose shadow memory takes from
// the same limit. The server's binary is built without it.
func limitsMemory(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("the address space of the child is limited on Linux only")
	}
	if raceDetector {
		t.Skip("the race detector's shadow memory takes from the address space of the child")
	}
}

func child(limits Limits, mode string) *Sandbox {
	return New(limits, os.Args[0], mode)
}

func testdata(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// The child makes the preview MakeWebPPreview makes, of every kind of WebP that worker does not decode
// itself, and the size of the image comes along.
func TestEveryUnboundedWebPGetsItsPreviewFromTheChild(t *testing.T) {
	pattern := image.NewNRGBA(image.Rect(0, 0, 1000, 300))
	for y := range 300 {
		for x := range 1000 {
			pattern.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 90, A: 255})
		}
	}
	sandbox := child(production, "thumbnail")
	for _, c := range []struct {
		name          string
		data          []byte
		width, height int
	}{
		{"lossless", testdata(t, "lossless.webp"), 640, 480},
		{"lossy with a compressed alpha channel", testdata(t, "lossy-with-alpha.webp"), 640, 480},
		{"lossless and larger than the box", imagingtest.Lossless(pattern), 1000, 300},
		{"animated, lossy", testdata(t, "animated.webp"), 320, 240},
		{"animated, lossless", testdata(t, "animated-lossless.webp"), 320, 240},
	} {
		if _, err := imaging.MakePreview(imaging.TypeWebP, c.data, 720, 540, 100_000_000); !errors.Is(err, imaging.ErrUnbounded) {
			t.Fatalf("%s: worker decodes it itself (%v)", c.name, err)
		}
		preview, err := sandbox.MakePreview(t.Context(), c.data, 720, 540)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		want, err := imaging.MakeWebPPreview(c.data, 720, 540)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(preview.Data, want.Data) || preview.ContentType != want.ContentType {
			t.Errorf("%s: the child wrote another preview than MakeWebPPreview makes", c.name)
		}
		if preview.Width != c.width || preview.Height != c.height ||
			preview.PreviewWidth != want.PreviewWidth || preview.PreviewHeight != want.PreviewHeight {
			t.Errorf("%s: image %dx%d, preview %dx%d; want %dx%d and %dx%d", c.name, preview.Width, preview.Height,
				preview.PreviewWidth, preview.PreviewHeight, c.width, c.height, want.PreviewWidth, want.PreviewHeight)
		}
	}
}

// A WebP that claims a small image and decodes large costs the child and nothing else: past its memory
// limit the child ends, and the image gets no preview. With room enough, the same image has one, so it is
// the limit that ends it.
func TestACraftedImageEndsTheChildAtItsMemoryLimit(t *testing.T) {
	limitsMemory(t)
	crafted := imagingtest.ManyTables(true)
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := child(Limits{Memory: 96 << 20, Time: TimeLimit}, "thumbnail").MakePreview(t.Context(), crafted, 720, 540)
	runtime.ReadMemStats(&after)
	if !errors.Is(err, imaging.ErrTooLarge) || !strings.Contains(err.Error(), "ran out of its memory") {
		t.Errorf("with 96 MiB: %v, want ErrTooLarge for memory", err)
	}
	// The caller holds the image and what the child wrote on standard error, not what decoding it takes.
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 10_000_000 {
		t.Errorf("the caller allocated %d MB", allocated/1_000_000)
	}
	preview, err := child(Limits{Memory: 1 << 30, Time: TimeLimit}, "thumbnail").MakePreview(t.Context(), crafted, 720, 540)
	if err != nil || preview.Width != 204 || preview.PreviewWidth != 204 {
		t.Errorf("with 1 GiB: %+v, %v; want a preview of 204x204", preview.PreviewWidth, err)
	}
	// What a legitimate image needs fits into the same 96 MiB; the runtime may take a second arena of 64 MiB
	// for it.
	if _, err := child(Limits{Memory: 96 << 20, Time: TimeLimit}, "thumbnail").MakePreview(t.Context(), testdata(t, "lossless.webp"), 720, 540); err != nil {
		t.Errorf("a lossless photo with 96 MiB: %v", err)
	}
}

// The limit of a pod of the worker role leaves room for an image as large as worker decodes itself, 25
// megapixels (100 MB), and ends one whose pixels alone take a gigabyte. Both are a few bytes: the colour of
// a lossless WebP may be the same everywhere.
func TestTheMemoryLimitOfWorkerFitsAnImageAsLargeAsWorkerDecodesItself(t *testing.T) {
	limitsMemory(t)
	red := color.NRGBA{R: 200, A: 255}
	preview, err := child(production, "thumbnail").MakePreview(t.Context(), imagingtest.Solid(5000, 5000, red), 720, 540)
	if err != nil || preview.Width != 5000 || preview.PreviewWidth != 540 {
		t.Errorf("25 megapixels: %d wide, preview %d wide, %v; want 5000 and 540", preview.Width, preview.PreviewWidth, err)
	}
	_, err = child(production, "thumbnail").MakePreview(t.Context(), imagingtest.Solid(16384, 16384, red), 720, 540)
	if !errors.Is(err, imaging.ErrTooLarge) || !strings.Contains(err.Error(), "ran out of its memory") {
		t.Errorf("268 megapixels: %v, want ErrTooLarge for memory", err)
	}
}

func TestAChildThatTakesTooLongIsEnded(t *testing.T) {
	start := time.Now()
	_, err := child(Limits{Memory: Memory, Time: 200 * time.Millisecond}, "sleep").MakePreview(t.Context(), testdata(t, "lossless.webp"), 720, 540)
	if !errors.Is(err, imaging.ErrTooLarge) || !strings.Contains(err.Error(), "longer than 200ms") {
		t.Errorf("%v, want ErrTooLarge for time", err)
	}
	if took := time.Since(start); took > 10*time.Second {
		t.Errorf("the child was ended after %s", took)
	}
}

// When the job ends, so does the child, and that is the job's error, not a verdict on the image.
func TestTheEndOfTheJobEndsTheChild(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	_, err := child(production, "sleep").MakePreview(ctx, testdata(t, "lossless.webp"), 720, 540)
	if !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, imaging.ErrTooLarge) {
		t.Errorf("%v, want the end of the context", err)
	}
}

// Whatever the child does not turn into a preview is no image: an image it cannot read, a crash, nothing
// written, or more than a preview can be.
func TestWhatTheChildDoesNotTurnIntoAPreviewIsNoImage(t *testing.T) {
	broken := bytes.Clone(testdata(t, "lossless.webp"))
	for i := 30; i < len(broken); i++ {
		broken[i] = 0xff
	}
	for _, c := range []struct {
		name string
		mode string
		data []byte
	}{
		{"an image the child cannot read", "thumbnail", broken},
		{"a child that crashes", "crash", testdata(t, "lossless.webp")},
		{"a child that writes nothing", "hold", testdata(t, "lossless.webp")},
	} {
		if _, err := child(production, c.mode).MakePreview(t.Context(), c.data, 720, 540); !errors.Is(err, imaging.ErrNotAnImage) {
			t.Errorf("%s: %v, want ErrNotAnImage", c.name, err)
		}
	}
}

// Worker keeps at most maxOutput bytes of what the child writes as the preview and maxDiagnosis of what it
// writes on standard error, however much it writes: worker's memory does not depend on the child.
func TestWhatTheChildWritesIsKeptOnlyUpToItsLimit(t *testing.T) {
	out, err := child(production, "flood").run(t.Context(), nil, 720, 540)
	if !errors.Is(err, imaging.ErrNotAnImage) || !strings.Contains(err.Error(), "wrote more than") || out != nil {
		t.Errorf("a child that writes %d bytes: %d kept, %v; want none and ErrNotAnImage for too much", 2*maxOutput, len(out), err)
	}
	_, err = child(production, "chatter").run(t.Context(), nil, 720, 540)
	if err == nil {
		t.Fatal("a child that cannot start is no error")
	}
	if kept := strings.Count(err.Error(), "x"); kept == 0 || kept > maxDiagnosis {
		t.Errorf("of %d bytes on standard error, %d kept; want at most %d", 4*maxDiagnosis, kept, maxDiagnosis)
	}
}

// A child that does not start, cannot limit itself or is ended from outside is no fault of the image: the
// job fails and is tried again rather than leaving the image without a preview for good.
func TestAChildThatCannotRunIsAnError(t *testing.T) {
	for _, c := range []struct {
		name    string
		sandbox *Sandbox
	}{
		{"without a memory limit to set", child(Limits{Time: TimeLimit}, "thumbnail")},
		{"a command that does not exist", New(production, filepath.Join(t.TempDir(), "missing"), "thumbnail")},
		{"ended by the kernel, as when the pod runs short of memory", child(production, "killed")},
	} {
		_, err := c.sandbox.MakePreview(t.Context(), testdata(t, "lossless.webp"), 720, 540)
		if err == nil || errors.Is(err, imaging.ErrNotAnImage) || errors.Is(err, imaging.ErrTooLarge) {
			t.Errorf("%s: %v, want an error of its own", c.name, err)
		}
	}
}

// The child gets none of worker's environment, which holds its secrets; only its memory limit.
func TestTheChildGetsNothingOfTheEnvironment(t *testing.T) {
	t.Setenv("NACHO_DATABASE_PASSWORD", "secret")
	out, err := child(production, "environment").run(t.Context(), nil, 720, 540)
	if err != nil {
		t.Fatal(err)
	}
	if want := "GOMEMLIMIT=" + strconv.Itoa(Memory/4*3); string(out) != want {
		t.Errorf("the environment of the child is %q, want %q", out, want)
	}
}

// When memory runs short in the pod, the kernel ends the child before worker: the child ranks itself first.
func TestTheChildIsTheFirstTheKernelEndsWhenMemoryRunsShort(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the OOM killer is Linux's")
	}
	out, err := child(production, "confined").run(t.Context(), nil, 720, 540)
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != "1000" {
		t.Errorf("the child's oom_score_adj is %q, want 1000", out)
	}
}

// A pod runs one child at a time, so that its memory counts once: a second waits for the first.
func TestOneChildRunsAtATime(t *testing.T) {
	sandbox := child(production, "hold")
	start := time.Now()
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if _, err := sandbox.MakePreview(t.Context(), testdata(t, "lossless.webp"), 720, 540); !errors.Is(err, imaging.ErrNotAnImage) {
				t.Errorf("%v, want ErrNotAnImage for nothing written", err)
			}
		})
	}
	wg.Wait()
	// Each child holds for 300 ms; side by side both would be done after that.
	if took := time.Since(start); took < 600*time.Millisecond {
		t.Errorf("both children were done after %s: they ran side by side", took)
	}
	// One that waits gives up when its job ends.
	sandbox.turn <- struct{}{}
	defer func() { <-sandbox.turn }()
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if _, err := sandbox.MakePreview(ctx, testdata(t, "lossless.webp"), 720, 540); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("waiting for its turn: %v, want the end of the context", err)
	}
}
