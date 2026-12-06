package clamav

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

// fakeClamd answers one connection: it reads the stream as clamd does and answers with what answer
// returns for the bytes it got.
func fakeClamd(t *testing.T, answer func(received []byte) string) (string, <-chan []byte) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	got := make(chan []byte, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		command := make([]byte, len("zINSTREAM\x00"))
		if _, err := io.ReadFull(conn, command); err != nil || string(command) != "zINSTREAM\x00" {
			got <- nil
			return
		}
		var received bytes.Buffer
		for {
			var size [4]byte
			if _, err := io.ReadFull(conn, size[:]); err != nil {
				got <- nil
				return
			}
			n := binary.BigEndian.Uint32(size[:])
			if n == 0 {
				break
			}
			if _, err := io.CopyN(&received, conn, int64(n)); err != nil {
				got <- nil
				return
			}
		}
		got <- received.Bytes()
		_, _ = io.WriteString(conn, answer(received.Bytes())+"\x00")
	}()
	return listener.Addr().String(), got
}

func TestTheFileGoesToClamdInPiecesAndItsAnswerIsRead(t *testing.T) {
	file := bytes.Repeat([]byte("nacho "), 50_000)
	for _, c := range []struct {
		answer string
		want   Result
	}{
		{"stream: OK", Result{Verdict: Clean}},
		{"stream: Eicar-Test-Signature FOUND", Result{Verdict: Infected, Name: "Eicar-Test-Signature"}},
		{"stream: Heuristics.Encrypted.Zip FOUND", Result{Verdict: Unscannable, Name: "Heuristics.Encrypted.Zip"}},
		{"stream: Heuristics.Limits.Exceeded.MaxScanSize FOUND", Result{Verdict: Unscannable, Name: "Heuristics.Limits.Exceeded.MaxScanSize"}},
	} {
		address, got := fakeClamd(t, func([]byte) string { return c.answer })
		result, err := New(address).Scan(context.Background(), bytes.NewReader(file))
		if err != nil {
			t.Fatalf("%s: %v", c.answer, err)
		}
		if result != c.want {
			t.Errorf("%s: %+v, want %+v", c.answer, result, c.want)
		}
		if received := <-got; !bytes.Equal(received, file) {
			t.Errorf("%s: clamd got %d bytes, want %d", c.answer, len(received), len(file))
		}
	}
}

func TestAnAnswerThatIsNoVerdictIsAnError(t *testing.T) {
	for _, answer := range []string{"INSTREAM size limit exceeded. ERROR", "stream: lstat() failed ERROR", "stream:  FOUND", "PONG"} {
		address, _ := fakeClamd(t, func([]byte) string { return answer })
		if result, err := New(address).Scan(context.Background(), strings.NewReader("x")); err == nil {
			t.Errorf("%q: %+v, want an error", answer, result)
		}
	}
}

// A file that cannot be read to its end is not judged: clamd would call clean what it saw of it. A body
// from the object store that breaks off ends with io.ErrUnexpectedEOF, not with io.EOF.
func TestAFileThatBreaksOffIsNotJudged(t *testing.T) {
	for _, cause := range []error{errors.New("connection reset"), io.ErrUnexpectedEOF} {
		address, _ := fakeClamd(t, func([]byte) string { return "stream: OK" })
		broken := io.MultiReader(strings.NewReader("nacho"), errorReader{cause})
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		started := time.Now()
		if result, err := New(address).Scan(ctx, broken); err == nil {
			t.Errorf("%v: %+v, want an error", cause, result)
		}
		if waited := time.Since(started); waited > 2*time.Second {
			t.Errorf("%v: waited %v for an answer to a stream that never ended", cause, waited)
		}
		cancel()
	}
}

// A reader may give less than asked at a time; only its io.EOF ends the file.
func TestAFileThatComesInSmallPiecesGoesWhole(t *testing.T) {
	file := bytes.Repeat([]byte("nacho "), 50_000)
	address, got := fakeClamd(t, func([]byte) string { return "stream: OK" })
	if _, err := New(address).Scan(context.Background(), iotest.HalfReader(bytes.NewReader(file))); err != nil {
		t.Fatal(err)
	}
	if received := <-got; !bytes.Equal(received, file) {
		t.Errorf("clamd got %d bytes, want %d", len(received), len(file))
	}
}

func TestAClamdThatIsNotThereIsAnError(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	if _, err := New(address).Scan(context.Background(), strings.NewReader("x")); err == nil {
		t.Error("no error without clamd")
	}
}

func TestAClamdThatDoesNotAnswerEndsWithTheContext(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			defer func() { _ = conn.Close() }()
			_, _ = io.Copy(io.Discard, conn)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if _, err := New(listener.Addr().String()).Scan(ctx, strings.NewReader("x")); err == nil {
		t.Error("no error from a clamd that never answers")
	}
}

type errorReader struct{ err error }

func (r errorReader) Read([]byte) (int, error) { return 0, r.err }
