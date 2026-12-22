package dictate

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
)

// fakeCleaner upper-cases, and keeps a list of what was asked of it.
type fakeCleaner struct {
	mu    sync.Mutex
	did   []string
	fail  bool // the next load fails
	stuck bool // CleanUp waits for its context
}

func (f *fakeCleaner) note(s string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.did = append(f.did, s)
}

func (f *fakeCleaner) list() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.did)
}

func (f *fakeCleaner) Load(dir string) error {
	f.note("load " + dir)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail {
		f.fail = false
		return errors.New("damaged")
	}
	return nil
}

func (f *fakeCleaner) Unload() { f.note("unload") }

func (f *fakeCleaner) CleanUp(ctx context.Context, text string, _ []string) (string, error) {
	if f.stuck {
		<-ctx.Done()
		return "", ctx.Err()
	}
	return strings.ToUpper(text), nil
}

// blockingBackend holds Transcribe until released.
type blockingBackend struct {
	fakeBackend
	busy, free chan struct{}
}

func (b *blockingBackend) Transcribe([]float32, string) (string, error) {
	close(b.busy)
	<-b.free
	return "Heard.", nil
}

type served struct {
	t        *testing.T
	in       *io.PipeWriter
	out      syncBuffer
	pressure chan Pressure
	done     chan error
}

func serve(t *testing.T, b Backend, c Cleaner) *served {
	in, w := io.Pipe()
	s := &served{t: t, in: w, pressure: make(chan Pressure), done: make(chan error, 1)}
	srv := NewServer(b, &s.out, slog.New(slog.DiscardHandler))
	if c != nil {
		srv.SetCleaner(c)
	}
	go func() { s.done <- srv.Serve(context.Background(), in, s.pressure) }()
	return s
}

func (s *served) send(steps ...step) {
	s.t.Helper()
	for _, st := range steps {
		if _, err := io.WriteString(s.in, st.line+"\n"); err != nil {
			s.t.Fatal(err)
		}
	}
}

// ask sends a clean_up with id and waits for the reply that has want in it.
func (s *served) ask(id int, want string) {
	s.t.Helper()
	s.send(req(id, MethodCleanUp, CleanUpParams{Text: "so"}))
	waitFor(s.t, &s.out, want)
}

func (s *served) end() {
	s.t.Helper()
	_ = s.in.Close()
	if err := <-s.done; err != nil {
		s.t.Fatal(err)
	}
}

// The clean-up model is there exactly while Whisper is.
func TestCleanerFollowsWhisper(t *testing.T) {
	c := &fakeCleaner{}
	s := serve(t, &fakeBackend{}, c)
	s.send(req(10, MethodCleanUpModel, CleanUpModelParams{Dir: "/m"}))
	s.ask(11, `{"id":11,"error":{"message":"the clean-up model is not loaded"}}`)
	s.send(load)
	waitFor(t, &s.out, `"id":1,`)
	s.ask(12, `{"id":12,"result":{"text":"SO"}}`)
	s.pressure <- PressureWarn
	waitFor(t, &s.out, evUnloaded)
	s.ask(13, `{"id":13,"error"`)
	s.send(load) // Whisper is wanted again, and nobody says where the clean-up model is
	waitFor(t, &s.out, evUnloaded+"\n"+`{"id":13`)
	s.send(req(14, MethodStatus, nil))
	waitFor(t, &s.out, `{"id":14`)
	s.ask(15, `{"id":15,"result":{"text":"SO"}}`)
	s.send(req(16, MethodCleanUpModel, CleanUpModelParams{}))
	waitFor(t, &s.out, ok(16))
	s.ask(17, `{"id":17,"error"`)
	s.end()
	got := slices.DeleteFunc(c.list(), func(did string) bool { return did == "unload" })
	if want := []string{"load /m", "load /m"}; !slices.Equal(got, want) {
		t.Errorf("loads %q, want %q", got, want)
	}
	if did := c.list(); did[len(did)-1] != "unload" {
		t.Errorf("did %q: the model is still loaded", did)
	}
}

func TestCleanerFails(t *testing.T) {
	c := &fakeCleaner{fail: true}
	s := serve(t, &fakeBackend{}, c)
	s.send(req(10, MethodCleanUpModel, CleanUpModelParams{Dir: "/m"}), load)
	waitFor(t, &s.out, `"id":1,`)
	s.ask(11, `{"id":11,"error"`)
	s.send(req(12, MethodUnload, nil))
	waitFor(t, &s.out, ok(12))
	s.send(load)
	waitFor(t, &s.out, ok(12)+"\n"+evLoading)
	s.send(req(13, MethodStatus, nil))
	waitFor(t, &s.out, `{"id":13`)
	s.ask(14, `{"id":14,"result":{"text":"SO"}}`)
	s.end()
}

func TestCleanerStuck(t *testing.T) {
	s := serve(t, &fakeBackend{}, &fakeCleaner{stuck: true})
	s.send(req(10, MethodCleanUpModel, CleanUpModelParams{Dir: "/m"}), load)
	waitFor(t, &s.out, `"id":1,`)
	s.ask(11, `{"id":11,"error":{"message":"context deadline exceeded"}}`)
	s.end()
}

// A phrase is cleaned up while Whisper is on the next one.
func TestCleanUpDuringTranscription(t *testing.T) {
	b := &blockingBackend{busy: make(chan struct{}), free: make(chan struct{})}
	s := serve(t, b, &fakeCleaner{})
	s.send(req(10, MethodCleanUpModel, CleanUpModelParams{Dir: "/m"}), load, begin)
	s.send(steps(speech, silence)...)
	<-b.busy
	s.ask(11, `{"id":11,"result":{"text":"SO"}}`)
	close(b.free)
	waitFor(t, &s.out, "Heard.")
	s.end()
}

func TestNoCleaner(t *testing.T) {
	s := serve(t, &fakeBackend{}, nil)
	s.send(req(10, MethodCleanUpModel, CleanUpModelParams{Dir: "/m"}))
	waitFor(t, &s.out, `{"id":10,"error":{"message":"the clean-up model is not loaded"}}`)
	s.ask(11, `{"id":11,"error"`)
	s.end()
}
