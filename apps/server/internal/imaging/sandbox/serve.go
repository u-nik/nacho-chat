package sandbox

import (
	"errors"
	"flag"
	"fmt"
	"io"

	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
)

// Serve is the child, `nacho thumbnail -width <pixels> -height <pixels> -memory <bytes>`: it confines
// itself (see confine), reads a WebP from stdin and writes its preview to stdout, a JPEG or a PNG that fits
// into width by height pixels. It returns the exit code: 0 with a preview, exitNotAnImage for an image it
// cannot read, exitUnusable if it cannot confine itself or its arguments are wrong. Memory it cannot get
// ends it through the runtime.
func Serve(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("thumbnail", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	width := flags.Int("width", 0, "")
	height := flags.Int("height", 0, "")
	memory := flags.Int64("memory", 0, "")
	if err := flags.Parse(args); err != nil || flags.NArg() > 0 || *width <= 0 || *height <= 0 || *memory <= 0 {
		say(stderr, "usage: nacho thumbnail -width <pixels> -height <pixels> -memory <bytes>")
		return exitUnusable
	}
	if err := confine(*memory); err != nil {
		say(stderr, "confine the child: "+err.Error())
		return exitUnusable
	}
	data, err := io.ReadAll(stdin)
	if err != nil {
		say(stderr, "read the image: "+err.Error())
		return 1
	}
	preview, err := imaging.MakeWebPPreview(data, *width, *height)
	if errors.Is(err, imaging.ErrNotAnImage) {
		return exitNotAnImage
	}
	if err != nil {
		say(stderr, "make the preview: "+err.Error())
		return 1
	}
	if _, err := stdout.Write(preview.Data); err != nil {
		say(stderr, "write the preview: "+err.Error())
		return 1
	}
	return 0
}

// confine ranks the child first for the kernel's OOM killer, so that memory running short in the pod ends
// it rather than worker, and limits its address space to what it holds now and memory bytes more.
func confine(memory int64) error {
	if err := yieldToOOMKiller(); err != nil {
		return err
	}
	if err := limitAddressSpace(memory); err != nil {
		return fmt.Errorf("limit the memory: %w", err)
	}
	return nil
}

// say writes a line for worker, which reads it only to tell why the child ended. If even that fails,
// the exit code still says it.
func say(stderr io.Writer, line string) {
	_, _ = fmt.Fprintln(stderr, line)
}
