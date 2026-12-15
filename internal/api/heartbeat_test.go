package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// These tests run on synctest's clock, which moves only once everything in the test waits:
// a slow machine cannot put a tick where the code under test does not. The timeouts are on
// that clock too.

func TestHeartbeatTimer(t *testing.T) {
	const every = time.Second
	// tickedIn lets d pass and reports whether h fired in it.
	tickedIn := func(h *heartbeat, d time.Duration) bool {
		time.Sleep(d)
		synctest.Wait()
		select {
		case <-h.C():
			return true
		default:
			return false
		}
	}
	// beats wants the next tick after exactly one interval.
	beats := func(t *testing.T, h *heartbeat) {
		t.Helper()
		if tickedIn(h, every-1) {
			t.Fatal("ticked before the interval was over")
		}
		if !tickedIn(h, 1) {
			t.Fatal("no tick after a silent interval")
		}
	}
	tests := []struct {
		name string
		run  func(t *testing.T, h *heartbeat)
	}{
		{"fires after a silent interval", beats},
		{"resets keep it quiet, then it fires", func(t *testing.T, h *heartbeat) {
			for range 8 {
				if tickedIn(h, every-1) {
					t.Fatal("ticked although reset within every interval")
				}
				h.Reset()
			}
			beats(t, h)
		}},
		{"a reset after a tick fires again", func(t *testing.T, h *heartbeat) {
			beats(t, h)
			h.Reset()
			beats(t, h)
		}},
		{"stop silences it", func(t *testing.T, h *heartbeat) {
			h.Stop()
			if tickedIn(h, 3*every) {
				t.Fatal("ticked after Stop")
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := newHeartbeat(every)
				defer h.Stop()
				tt.run(t, h)
			})
		})
	}
	if got := newHeartbeat(0); got.every != HeartbeatInterval {
		t.Errorf("zero interval = %s, want HeartbeatInterval", got.every)
	}
}

// beatStream is one long-lived stream under test: msgs carries "heartbeat" or "event"
// per message received after the stream's opening snapshot(s); poke makes the daemon
// send a real event; done closes when the server handler has returned.
type beatStream struct {
	msgs chan string
	poke func(t *testing.T)
	done chan struct{}
}

// streamDone wraps route's handler to close done when the (single) Watch or Attach
// request's handler returns: the stream's server side ended.
func streamDone(r Route, done chan struct{}) http.Handler {
	mux := http.NewServeMux()
	mux.Handle(r.Path, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.Handler.ServeHTTP(w, req)
		if strings.HasSuffix(req.URL.Path, "/Watch") || strings.HasSuffix(req.URL.Path, "/WatchThread") || strings.HasSuffix(req.URL.Path, "/Attach") ||
			strings.HasSuffix(req.URL.Path, "/WatchBoard") {
			close(done)
		}
	}))
	return mux
}

// serveOnce serves route (streamDone) on a real connection.
func serveOnce(t *testing.T, r Route, done chan struct{}) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(streamDone(r, done))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv
}

// inProcess is a connect client's transport that calls the handler itself, the response a
// pipe between the two. A socket would not do: synctest's clock stands still while a
// goroutine waits for one.
type inProcess struct{ http.Handler }

const inProcessURL = "http://in-process"

func (p inProcess) Do(req *http.Request) (*http.Response, error) {
	body, w := io.Pipe()
	// A call that is cancelled has no response any more: what the handler still writes fails.
	stop := context.AfterFunc(req.Context(), func() { _ = body.CloseWithError(req.Context().Err()) })
	rec := &pipeResponse{header: http.Header{}, body: w, sent: make(chan struct{})}
	go func() {
		defer stop()
		p.ServeHTTP(rec, req)
		rec.WriteHeader(http.StatusOK)
		_ = w.Close()
	}()
	<-rec.sent
	return &http.Response{StatusCode: rec.code, Header: rec.out, Body: body, Request: req, ProtoMajor: 2}, nil
}

// pipeResponse is the handler's side of an inProcess call.
type pipeResponse struct {
	header, out http.Header // out is header as it was sent
	code        int
	body        *io.PipeWriter
	sent        chan struct{} // closed with the headers
}

func (r *pipeResponse) Header() http.Header { return r.header }

func (r *pipeResponse) WriteHeader(code int) {
	if r.code == 0 {
		r.code, r.out = code, r.header.Clone()
		close(r.sent)
	}
}

func (r *pipeResponse) Write(b []byte) (int, error) {
	r.WriteHeader(http.StatusOK)
	return r.body.Write(b)
}

func (r *pipeResponse) Flush() { r.WriteHeader(http.StatusOK) }

// pump classifies a client stream's messages until it ends.
func pump[T any](s interface {
	Receive() bool
	Msg() *T
}, isBeat func(*T) bool) chan string {
	out := make(chan string, 1024)
	go func() {
		defer close(out)
		for s.Receive() {
			if isBeat(s.Msg()) {
				out <- "heartbeat"
			} else {
				out <- "event"
			}
		}
	}()
	return out
}

func openThreadBeats(t *testing.T, ctx context.Context, every time.Duration) beatStream {
	b := bus.New()
	fake := threadtest.New(b)
	fake.Put(thread.Thread{ID: "s1", State: thread.StateConnected})
	done := make(chan struct{})
	c := codefoundryv1connect.NewThreadServiceClient(inProcess{streamDone((&Thread{store: fake, bus: b, beat: every}).Route(), done)}, inProcessURL)
	s, err := c.WatchThread(ctx, connect.NewRequest(&v1.WatchThreadRequest{ThreadId: "s1"}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if !s.Receive() || s.Msg().GetSnapshot() == nil {
		t.Fatalf("no snapshot: %v", s.Err())
	}
	return beatStream{
		msgs: pump(s, func(m *v1.ThreadEvent) bool { return m.GetHeartbeat() != nil }),
		poke: func(t *testing.T) {
			if _, err := fake.Send(ctx, "s1", thread.Message{Text: "x"}); err != nil {
				t.Error(err)
			}
		},
		done: done,
	}
}

func openAttachBeats(t *testing.T, ctx context.Context, every time.Duration) beatStream {
	fake := terminaltest.New(nil)
	done := make(chan struct{})
	c := codefoundryv1connect.NewTerminalServiceClient(inProcess{streamDone((&Terminal{store: fake, beat: every}).Route(), done)}, inProcessURL)
	created, err := c.Create(ctx, connect.NewRequest(&v1.CreateTerminalRequest{Argv: []string{"/bin/sh"}, Cols: 80, Rows: 24}))
	if err != nil {
		t.Fatal(err)
	}
	id := created.Msg.GetTerminal().GetId()
	s, err := c.Attach(ctx, connect.NewRequest(&v1.AttachRequest{Id: id}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if !s.Receive() || s.Msg().GetSnapshot() == nil {
		t.Fatalf("no snapshot: %v", s.Err())
	}
	return beatStream{
		msgs: pump(s, func(m *v1.AttachEvent) bool { return m.GetHeartbeat() != nil }),
		poke: func(t *testing.T) {
			if err := fake.Emit(id, []byte("x")); err != nil {
				t.Error(err)
			}
		},
		done: done,
	}
}

func openEventBeats(t *testing.T, ctx context.Context, every time.Duration) beatStream {
	b := bus.New()
	fake := threadtest.New(b)
	done := make(chan struct{})
	c := codefoundryv1connect.NewEventServiceClient(inProcess{streamDone((&Events{deps: EventsDeps{Bus: b, Thread: fake, Done: ctx.Done()}, beat: every}).Route(), done)}, inProcessURL)
	s, err := c.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_THREAD_LIST}}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if !s.Receive() || s.Msg().GetThreadList() == nil {
		t.Fatalf("no thread snapshot: %v", s.Err())
	}
	n := 0
	return beatStream{
		msgs: pump(s, func(m *v1.Event) bool { return m.GetHeartbeat() != nil }),
		poke: func(*testing.T) {
			n++
			fake.Put(thread.Thread{ID: "s1", Name: string(rune('a' + n%26))})
		},
		done: done,
	}
}

// emberSnap is a fixed Ember board for WatchBoard.
type emberSnap struct{ EmberVersions }

func (emberSnap) Snapshot() *ember.Snapshot {
	return &ember.Snapshot{Status: ember.Status{Enabled: true}}
}

func openEmberBeats(t *testing.T, ctx context.Context, every time.Duration) beatStream {
	b := bus.New()
	done := make(chan struct{})
	c := codefoundryv1connect.NewEmberServiceClient(inProcess{streamDone((&Ember{store: emberSnap{}, bus: b, beat: every}).Route(), done)}, inProcessURL)
	s, err := c.WatchBoard(ctx, connect.NewRequest(&v1.WatchEmberBoardRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if !s.Receive() || s.Msg().GetStatus() == nil || s.Msg().GetHeartbeat() != nil {
		t.Fatalf("no board: %v", s.Err())
	}
	return beatStream{
		msgs: pump(s, func(m *v1.EmberBoard) bool { return m.GetHeartbeat() != nil }),
		poke: func(*testing.T) { bus.Publish(b, ember.Changed{}) },
		done: done,
	}
}

// in lets d pass and counts each kind of message that came in it.
func (s beatStream) in(d time.Duration) map[string]int {
	time.Sleep(d)
	synctest.Wait()
	got := map[string]int{}
	for {
		select {
		case m, ok := <-s.msgs:
			if !ok {
				return got
			}
			got[m]++
		default:
			return got
		}
	}
}

// TestStreamHeartbeats: each long-lived stream the GUI holds sends a heartbeat after an
// interval of silence, never while real events keep it busy, and stops (handler returns)
// when the client goes away.
func TestStreamHeartbeats(t *testing.T) {
	const every = time.Second
	streams := []struct {
		name string
		open func(*testing.T, context.Context, time.Duration) beatStream
	}{
		{"ThreadService.WatchThread", openThreadBeats},
		{"TerminalService.Attach", openAttachBeats},
		{"EventService.Watch", openEventBeats},
		{"EmberService.WatchBoard", openEmberBeats},
	}
	scenarios := []struct {
		name string
		run  func(t *testing.T, s beatStream, cancel context.CancelFunc)
	}{
		{"idle stream beats every interval", func(t *testing.T, s beatStream, _ context.CancelFunc) {
			for i := range 4 {
				if got := s.in(every - 1); len(got) != 0 {
					t.Fatalf("got %v before interval %d was over, want silence", got, i+1)
				}
				if got := s.in(1); got["heartbeat"] != 1 || got["event"] != 0 {
					t.Fatalf("at the end of interval %d got %v, want one heartbeat", i+1, got)
				}
			}
		}},
		{"real events reset the timer", func(t *testing.T, s beatStream, _ context.CancelFunc) {
			// Each event comes just before the heartbeat would.
			for i := range 5 {
				if got := s.in(every - 1); len(got) != 0 {
					t.Fatalf("got %v within an interval of event %d, want silence", got, i)
				}
				s.poke(t)
				if got := s.in(0); got["event"] == 0 || got["heartbeat"] != 0 {
					t.Fatalf("event %d: got %v, want it and no heartbeat", i+1, got)
				}
			}
			// Quiet again: the heartbeat comes back, an interval after the last event.
			if got := s.in(every - 1); len(got) != 0 {
				t.Fatalf("got %v within an interval of the last event, want silence", got)
			}
			if got := s.in(1); got["heartbeat"] != 1 {
				t.Fatalf("after the events stopped got %v, want a heartbeat", got)
			}
		}},
		{"client cancel ends the stream", func(t *testing.T, s beatStream, cancel context.CancelFunc) {
			cancel()
			synctest.Wait()
			select {
			case <-s.done:
			default:
				t.Fatal("handler still running after the client cancelled")
			}
		}},
	}
	for _, st := range streams {
		for _, sc := range scenarios {
			t.Run(st.name+"/"+sc.name, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					ctx, cancel := context.WithTimeout(t.Context(), 100*every)
					defer cancel()
					sc.run(t, st.open(t, ctx, every), cancel)
				})
			})
		}
	}
}

// TestThreadWatchHeartbeatKeepsSeq: heartbeats carry no seq and do not advance it; the
// next real event follows the snapshot's seq directly.
func TestThreadWatchHeartbeatKeepsSeq(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 100*HeartbeatInterval)
		defer cancel()
		b := bus.New()
		fake := threadtest.New(b)
		fake.Put(thread.Thread{ID: "s1", State: thread.StateConnected})
		fake.PutItems("s1", thread.Item{ID: "u1", Kind: thread.KindUserMessage, Text: "hi"})
		h := streamDone((&Thread{store: fake, bus: b}).Route(), make(chan struct{}))
		c := codefoundryv1connect.NewThreadServiceClient(inProcess{h}, inProcessURL)
		s, err := c.WatchThread(ctx, connect.NewRequest(&v1.WatchThreadRequest{ThreadId: "s1"}))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = s.Close() }()
		if !s.Receive() || s.Msg().GetSnapshot() == nil {
			t.Fatalf("no snapshot: %v", s.Err())
		}
		seq := s.Msg().GetSnapshot().GetSeq()
		for range 2 {
			if !s.Receive() || s.Msg().GetHeartbeat() == nil {
				t.Fatalf("want a heartbeat, got %v (%v)", s.Msg(), s.Err())
			}
		}
		if _, err := fake.Send(ctx, "s1", thread.Message{Text: "more"}); err != nil {
			t.Fatal(err)
		}
		if !s.Receive() {
			t.Fatalf("stream ended: %v", s.Err())
		}
		if got := s.Msg().GetAppended().GetSeq(); got != seq+1 {
			t.Fatalf("got %v after heartbeats, want an item appended with seq %d", s.Msg(), seq+1)
		}
	})
}

// TestThreadWatchQuietAfterSnapshot: until the interval is over, nothing follows the
// snapshot. The heartbeats that used to chase a snapshot were for fetch in WKWebView,
// which held a message's end back; the tunnel does not (docs/notes/ws-stall-workarounds.md).
func TestThreadWatchQuietAfterSnapshot(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Hour)
		defer cancel()
		s := openThreadBeats(t, ctx, time.Hour)
		if got := s.in(time.Hour - 1); len(got) != 0 {
			t.Fatalf("got %v after the snapshot, want silence", got)
		}
	})
}
