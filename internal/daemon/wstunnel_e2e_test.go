package daemon_test

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/coder/websocket"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/daemon"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/version"
	"github.com/alexwaumann/code-foundry/internal/wstunnel/wstunneltest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The real daemon: EventService.Watch through the tunnel on the loopback listener, the route
// absent from the pages listener, and at shutdown the end of stream, a clean close, and Run
// returning with the tunnel drained.
func TestTunnelOnTheRunningDaemon(t *testing.T) {
	home, err := os.MkdirTemp("/tmp", "cf-ws-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	t.Setenv("HOME", t.TempDir())
	p := paths.New(home)
	runCtx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- daemon.Run(runCtx, daemon.Options{Paths: p, Version: version.Info{Version: "test"}}) }()
	t.Cleanup(func() {
		stop()
		<-done
	})
	ep := waitEndpoint(t, p)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	root := "ws" + strings.TrimPrefix(ep.BaseURL, "http") + "/stream"
	origin := []string{"wails://localhost"}
	c, _, err := wstunneltest.Dial{URL: root + codefoundryv1connect.EventServiceWatchProcedure, Origins: origin}.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Conn.CloseNow() }()
	body, err := wstunneltest.Body(&v1.WatchEventsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Send(ctx, wstunneltest.Headers(ep.Token), body); err != nil {
		t.Fatal(err)
	}
	head, err := c.ReadHead(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if head.Status != http.StatusOK {
		t.Fatalf("head = %+v", head)
	}
	if f, err := c.ReadFrame(ctx); err != nil || f.End() {
		t.Fatalf("first frame = %+v, err %v", f, err)
	}

	raw, err := os.ReadFile(p.PagesPort())
	if err != nil {
		t.Fatal(err)
	}
	pages := "ws://127.0.0.1:" + strings.TrimSpace(string(raw)) + "/stream"
	if _, resp, err := (wstunneltest.Dial{URL: pages + codefoundryv1connect.EventServiceWatchProcedure, Origins: origin}).Open(ctx); err == nil || resp == nil || resp.StatusCode != http.StatusNotFound {
		t.Errorf("pages listener: resp %v, err %v", resp, err)
	}

	longestAction(ctx, t, root, ep.Token)
	exportThroughTheRelay(ctx, t, root, ep)

	stop()
	for {
		f, err := c.ReadFrame(ctx)
		if err != nil {
			t.Fatalf("the stream ended without its end of stream: %v", err)
		}
		if f.End() {
			break
		}
	}
	if code := c.ReadClose(ctx); code != websocket.StatusNormalClosure {
		t.Errorf("close = %v, want 1000", code)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("daemon.Run = %v", err)
		}
		done <- nil // for the cleanup
	case <-ctx.Done():
		t.Fatal("daemon did not shut down")
	}
	// Drained before the stores closed.
	logs, err := os.ReadFile(p.DaemonLog())
	if err != nil {
		t.Fatal(err)
	}
	closed, stores := strings.Index(string(logs), "tunnel closed"), strings.Index(string(logs), "closing stores")
	if closed < 0 || stores < closed {
		t.Errorf("tunnel closed at %d, stores closing at %d in:\n%s", closed, stores, logs)
	}
}

// longestAction sends an action of a trusted HTML file with as many bytes of arguments as any
// may have (pluginsdk/pageapi). It has to reach its handler, which knows no such file.
func longestAction(ctx context.Context, t *testing.T, root, token string) {
	t.Helper()
	longest := slices.MaxFunc(pageapi.Operations(), func(a, b pageapi.Operation) int { return cmp.Compare(a.ArgsLimit(), b.ArgsLimit()) })
	c, _, err := wstunneltest.Dial{URL: root + codefoundryv1connect.PageServiceInvokeArtifactActionProcedure, Origins: []string{"wails://localhost"}}.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Conn.CloseNow() }()
	body, err := wstunneltest.Body(&v1.InvokeArtifactActionRequest{
		Path: "/" + strings.Repeat("p", 4<<10), ArtifactId: "a", DocumentId: "d",
		Command: longest.Name, ArgsJson: strings.Repeat(" ", longest.ArgsLimit()),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Send(ctx, wstunneltest.Headers(token), body); err != nil {
		t.Fatal(err)
	}
	if head, err := c.ReadHead(ctx); err != nil || head.Status != http.StatusOK {
		t.Fatalf("%s with %d bytes of arguments: head %+v, err %v", longest.Name, longest.ArgsLimit(), head, err)
	}
	if f, err := c.ReadFrame(ctx); err != nil || !f.Contains(`"error"`) {
		t.Errorf("%s with %d bytes of arguments: frame %+v, err %v", longest.Name, longest.ArgsLimit(), f, err)
	}
}

// exportThroughTheRelay has a trusted page's Export write a CSV of 200 KiB with file.write, its
// call sent as the window sends it, through the tunnel.
func exportThroughTheRelay(ctx context.Context, t *testing.T, root string, ep client.Endpoint) {
	t.Helper()
	home := os.Getenv("HOME")
	page := filepath.Join(home, "page.html")
	if err := os.WriteFile(page, []byte("<!-- cf:artifact v1 --><!doctype html><p>A page"), 0o600); err != nil {
		t.Fatal(err)
	}
	c := client.NewLoopback(ep.BaseURL, ep.Token)
	user := &v1.UiContext{ActiveView: "settings"}
	got, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "page.get", Args: map[string]string{"path": page}, Context: user}))
	if err != nil {
		t.Fatal(err)
	}
	var seen struct {
		ETag string `json:"etag"`
	}
	if err := json.Unmarshal([]byte(got.Msg.ResultJson), &seen); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "page.trust", Args: map[string]string{"path": page, "etag": seen.ETag, "action": "trust"}, Context: user, Yes: true, Confirmed: true})); err != nil {
		t.Fatal(err)
	}
	got, err = c.Command.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "page.get", Args: map[string]string{"path": page}, Context: user}))
	if err != nil {
		t.Fatal(err)
	}
	var p command.PageView
	if err := json.Unmarshal([]byte(got.Msg.ResultJson), &p); err != nil {
		t.Fatal(err)
	}
	var csv strings.Builder
	for i := 0; csv.Len() < 200<<10; i++ {
		fmt.Fprintf(&csv, "%d,\"Café, Zürich\",\"say \"\"hi\"\"\"\n", i)
	}
	args, err := json.Marshal(map[string]string{"path": "rows.csv", "base": home, "text": csv.String()})
	if err != nil {
		t.Fatal(err)
	}
	tunnel, _, err := wstunneltest.Dial{URL: root + codefoundryv1connect.PageServiceInvokeArtifactActionProcedure, Origins: []string{"wails://localhost"}}.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tunnel.Conn.CloseNow() }()
	body, err := wstunneltest.Body(&v1.InvokeArtifactActionRequest{Path: p.Path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Command: "file.write", ArgsJson: string(args)})
	if err != nil {
		t.Fatal(err)
	}
	if err := tunnel.Send(ctx, wstunneltest.Headers(ep.Token), body); err != nil {
		t.Fatal(err)
	}
	if head, err := tunnel.ReadHead(ctx); err != nil || head.Status != http.StatusOK {
		t.Fatalf("file.write of %d bytes as sent: head %+v, err %v", len(args), head, err)
	}
	if f, err := tunnel.ReadFrame(ctx); err != nil || f.End() {
		t.Fatalf("file.write of %d bytes as sent: frame %q, err %v", len(args), f.Payload, err)
	}
	written, err := os.ReadFile(filepath.Join(home, "rows.csv"))
	if err != nil || string(written) != csv.String() {
		t.Errorf("rows.csv has %d bytes of %d: %v", len(written), csv.Len(), err)
	}
}
