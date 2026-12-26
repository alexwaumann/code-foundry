package wstunnel_test

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/coder/websocket"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/wstunnel"
	"github.com/alexwaumann/code-foundry/internal/wstunnel/wstunneltest"
)

// waiting opens a socket at the bare prefix, which names its stream later.
func (r *rig) waiting(ctx context.Context) *wstunneltest.Client {
	r.t.Helper()
	c, _, err := wstunneltest.Dial{URL: r.url("/"), Origins: []string{origin}}.Open(ctx)
	if err != nil {
		r.t.Fatal(err)
	}
	r.t.Cleanup(func() { _ = c.Conn.CloseNow() })
	return c
}

func reached(ended chan<- struct{}) handler {
	return func(context.Context, *connect.ServerStream[v1.AttachEvent]) error {
		close(ended)
		return nil
	}
}

// A name passes in a waiting socket's head exactly when it passes in a path: one function
// checks both.
func TestWaitingNamesTheSameStreams(t *testing.T) {
	stream := strings.TrimPrefix(wstunneltest.Stream, "/")
	names := []string{
		stream,
		strings.TrimPrefix(wstunneltest.Unary, "/"),
		strings.TrimPrefix(wstunneltest.ClientStream, "/"),
		"codefoundry.v1.TerminalService/Nope",
		"codefoundry.v1.Nope/Watch",
		"codefoundry.v1.AttachRequest/id",
		"",
		"codefoundry.v1.TerminalService",
		stream + "/",
		stream + "/more",
		"/" + stream,
		"preview/grant/index.html",
		"codefoundry.v1.TerminalService%2FAttach",
		stream + "?a=b",
	}
	tunnel := wstunnel.New(wstunnel.Options{
		AllowOrigin: func(o string) bool { return o == origin },
		Next:        http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("handler reached") }),
		Log:         slog.New(slog.DiscardHandler),
	})
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			// As a path: 426 is a name that passed, on a request that is no upgrade.
			req := httptest.NewRequest(http.MethodGet, "/stream/x", nil)
			req.URL.Path, req.URL.RawQuery = "/stream/"+name, ""
			req.Header.Set("Origin", origin)
			rec := httptest.NewRecorder()
			tunnel.ServeHTTP(rec, req)
			byPath := rec.Code == http.StatusUpgradeRequired
			if name == "" {
				byPath = false // the bare prefix is the waiting socket, not a name
			}

			ctx := testContext(t)
			ended := make(chan struct{})
			r := newRig(t, wstunnel.Options{}, reached(ended))
			c := r.waiting(ctx)
			if err := c.SendNamed(ctx, name, wstunneltest.Headers(token), requestBody(t)); err != nil {
				t.Fatal(err)
			}
			byHead := false
			if _, err := c.ReadHead(ctx); err == nil {
				byHead = true
				waitDone(t, ended, 5*time.Second, "the handler")
			} else if code := websocket.CloseStatus(err); code != websocket.StatusPolicyViolation {
				t.Errorf("close = %v, want 1008", code)
			}
			if byPath != byHead {
				t.Errorf("by path %v, by head %v", byPath, byHead)
			}
			if byHead != (name == stream) {
				t.Errorf("passed: %v", byHead)
			}
		})
	}
}

// A waiting socket outlasts the first frame's deadline, streams like any other once it names
// its stream, and logs as one.
func TestWaitingSocketStreams(t *testing.T) {
	ctx := testContext(t)
	ended := make(chan struct{})
	r := newRig(t, wstunnel.Options{FirstFrameTimeout: 50 * time.Millisecond}, hold(ended))
	c := r.waiting(ctx)
	time.Sleep(200 * time.Millisecond)
	if err := c.SendNamed(ctx, strings.TrimPrefix(wstunneltest.Stream, "/"), wstunneltest.Headers(token), requestBody(t)); err != nil {
		t.Fatal(err)
	}
	if head, err := c.ReadHead(ctx); err != nil || head.Status != http.StatusOK {
		t.Fatalf("head %+v, %v", head, err)
	}
	if err := c.Conn.Close(websocket.StatusNormalClosure, ""); err != nil {
		t.Fatal(err)
	}
	waitDone(t, ended, 5*time.Second, "the handler")
	if err := r.tunnel.Drain(ctx); err != nil {
		t.Fatal(err)
	}
	logs := r.logs.String()
	for _, want := range []string{"tunnel open", "procedure=" + wstunneltest.Stream, `reason="client closed"`} {
		if !strings.Contains(logs, want) {
			t.Errorf("logs lack %q: %s", want, logs)
		}
	}
}

// One that is never used closes at its deadline, or when the client or the daemon goes, and
// says nothing; one that names no stream, or a path's socket that names one, is a bad request.
func TestWaitingSocketEnds(t *testing.T) {
	stream := strings.TrimPrefix(wstunneltest.Stream, "/")
	tests := []struct {
		name string
		end  func(context.Context, *rig, *wstunneltest.Client)
		logs bool
	}{
		{"at its deadline", func(ctx context.Context, _ *rig, c *wstunneltest.Client) {
			start := time.Now()
			c.ReadClose(ctx)
			if d := time.Since(start); d > 5*time.Second {
				t.Errorf("closed after %v", d)
			}
		}, false},
		{"by the client", func(_ context.Context, _ *rig, c *wstunneltest.Client) {
			_ = c.Conn.Close(websocket.StatusNormalClosure, "")
		}, false},
		{"at shutdown", func(_ context.Context, r *rig, _ *wstunneltest.Client) { r.shutdown() }, false},
		{"with no stream named", func(ctx context.Context, _ *rig, c *wstunneltest.Client) {
			_ = c.Send(ctx, wstunneltest.Headers(token), requestBody(t))
			c.ReadClose(ctx)
		}, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ctx := testContext(t)
			r := newRig(t, wstunnel.Options{WaitingTimeout: 100 * time.Millisecond}, func(context.Context, *connect.ServerStream[v1.AttachEvent]) error {
				t.Error("handler reached")
				return nil
			})
			tc.end(ctx, r, r.waiting(ctx))
			if err := r.tunnel.Drain(ctx); err != nil {
				t.Fatal(err)
			}
			if logs := r.logs.String(); strings.Contains(logs, "tunnel") != tc.logs {
				t.Errorf("logs: %q", logs)
			}
		})
	}
	t.Run("a path's socket that names a stream", func(t *testing.T) {
		ctx := testContext(t)
		r := newRig(t, wstunnel.Options{}, func(context.Context, *connect.ServerStream[v1.AttachEvent]) error {
			t.Error("handler reached")
			return nil
		})
		c := r.dial(ctx)
		if err := c.SendNamed(ctx, stream, wstunneltest.Headers(token), requestBody(t)); err != nil {
			t.Fatal(err)
		}
		if _, err := c.ReadHead(ctx); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Errorf("read = %v, want a 1008", err)
		}
	})
}

// A waiting socket whose upgrade fails takes no place among the waiting.
func TestFailedUpgradesDoNotWait(t *testing.T) {
	ctx := testContext(t)
	r := newRig(t, wstunnel.Options{MaxWaiting: 2}, hold(make(chan struct{})))
	for range 3 {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.srv.URL+wstunnel.Prefix, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", origin)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusUpgradeRequired {
			t.Fatalf("plain GET: %d, want 426", resp.StatusCode)
		}
	}
	r.waiting(ctx)
	r.waiting(ctx)
}

// Past MaxWaiting a waiting socket is refused before the upgrade, and one that names its stream
// makes room.
func TestMaxWaiting(t *testing.T) {
	ctx := testContext(t)
	ended := make(chan struct{})
	r := newRig(t, wstunnel.Options{MaxWaiting: 2}, hold(ended))
	first := r.waiting(ctx)
	r.waiting(ctx)
	open := func() int {
		c, resp, err := wstunneltest.Dial{URL: r.url("/"), Origins: []string{origin}}.Open(ctx)
		if err == nil {
			_ = c.Conn.CloseNow()
			return http.StatusSwitchingProtocols
		}
		return resp.StatusCode
	}
	if code := open(); code != http.StatusServiceUnavailable {
		t.Errorf("third: %d, want 503", code)
	}
	// A path's socket waits on no one.
	r.dial(ctx)
	if err := first.SendNamed(ctx, strings.TrimPrefix(wstunneltest.Stream, "/"), wstunneltest.Headers(token), requestBody(t)); err != nil {
		t.Fatal(err)
	}
	if _, err := first.ReadHead(ctx); err != nil {
		t.Fatal(err)
	}
	if code := open(); code != http.StatusSwitchingProtocols {
		t.Errorf("after one was named: %d, want 101", code)
	}
}
