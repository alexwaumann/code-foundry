package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A page's call names its page, and Invoke runs it only while the page is trusted, whichever
// thread owns it. An untrusted one is PermissionDenied with the page's access as a detail, which
// the window draws the trust card from, whatever the GUI thought. A call that says it is a
// page's without naming its page is refused.
func TestInvokeChecksThePage(t *testing.T) {
	e := newPageEnv(t)
	provider := &artifactProvider{reading: make(chan context.Context, 64), finish: make(chan struct{})}
	close(provider.finish)
	client, _ := pageReadsOf(t, NewPage(e.store, e.root, nil).WithResources(provider))
	for _, tc := range []struct {
		path   string
		code   connect.Code // 0: runs
		detail bool
	}{
		{"made.html", 0, false},
		{".code-foundry/pages/t-1/own.html", 0, false},
		{"trusted.html", 0, false},
		{"~/trusted.html", 0, false},
		{"revoked.html", connect.CodePermissionDenied, true},
		{"shown.html", connect.CodePermissionDenied, true},
		{"new.html", connect.CodePermissionDenied, true},
		{".ssh/key.html", connect.CodePermissionDenied, false},
		// What is no page is refused as an untrusted one is (BeginArtifactUse).
		{"notes.txt", connect.CodePermissionDenied, false},
		{"missing.html", connect.CodePermissionDenied, false},
	} {
		path := tc.path
		if path[0] != '~' {
			path = filepath.Join(e.root, path)
		}
		_, err := client.Invoke(t.Context(), htmlRead(htmlRef(path, "", ""), "pr.list", "{}"))
		if code := connect.CodeOf(err); (tc.code == 0) != (err == nil) || (tc.code != 0 && code != tc.code) {
			t.Errorf("%q: %v, want code %v", tc.path, err, tc.code)
		}
		if read := len(provider.reading); read != map[bool]int{true: 1}[tc.code == 0] {
			t.Errorf("%q: read %d times", tc.path, read)
		}
		for len(provider.reading) > 0 {
			<-provider.reading
		}
		var ce *connect.Error
		if tc.detail {
			if !asConnect(err, &ce) {
				t.Fatalf("%q: not a connect error", tc.path)
			}
			got := pageAccessDetail(t, ce)
			if got.GetTrusted() || got.GetPath() != filepath.Join(e.root, tc.path) {
				t.Errorf("%q: detail %v", tc.path, got)
			}
		}
	}
	// A page origin with no page, as an older window sent it: refused, not taken as unnamed.
	reg := command.NewRegistry()
	if err := reg.Register(command.Command{Name: "x.list", Title: "List", Category: "X", ReadOnly: true,
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			t.Error("ran a page origin's call")
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	page := &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PAGE}
	if _, err := NewCommand(reg).Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "x.list", Context: page})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("Invoke with a page origin: %v", err)
	}
	if err := NewCommand(reg).Watch(t.Context(), connect.NewRequest(&v1.WatchCommandRequest{Name: "x.list", Context: page}), nil); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("Watch with a page origin: %v", err)
	}
}

func asConnect(err error, ce **connect.Error) bool { return errors.As(err, ce) }

func pageAccessDetail(t *testing.T, ce *connect.Error) *v1.PageAccess {
	t.Helper()
	for _, d := range ce.Details() {
		v, err := d.Value()
		if err != nil {
			t.Fatal(err)
		}
		if a, ok := v.(*v1.PageAccess); ok {
			return a
		}
	}
	t.Fatalf("no PageAccess detail in %v", ce)
	return nil
}

// EventService's page source: every page again on connect, then the page whose owner or
// trust changed, a page whose storage a write changed, and a removed thread (its pages lost their owner with its row).
func TestPageEventSource(t *testing.T) {
	e := newPageEnv(t)
	b := bus.New()
	s, err := page.New(context.Background(), page.Options{DB: dbtest.Open(t), Home: e.root, PagesRoot: filepath.Join(e.root, ".code-foundry", "pages"), StorageRoot: t.TempDir(), Bus: b})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	mux := http.NewServeMux()
	r := NewEvents(EventsDeps{Bus: b, Pages: s, Done: done}).Route()
	mux.Handle(r.Path, r.Handler)
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	c := codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stream, err := c.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_PAGE}}))
	if err != nil {
		t.Fatal(err)
	}
	next := func() *v1.PageEvent {
		t.Helper()
		for stream.Receive() {
			if m := stream.Msg(); m.GetHeartbeat() == nil {
				return m.GetPage()
			}
		}
		t.Fatalf("stream ended: %v", stream.Err())
		return nil
	}
	if ev := next(); !ev.GetAll() || len(ev.GetPaths()) != 0 {
		t.Fatalf("snapshot = %v, want all", ev)
	}
	pageEnv{root: e.root, store: s}.trust(t, filepath.Join(e.root, "new.html"), true)
	if ev := next(); !slices.Equal(ev.GetPaths(), []string{filepath.Join(e.root, "new.html")}) || ev.GetAll() {
		t.Errorf("trust event = %v", ev)
	}
	// A write to its storage names it in storage_paths, never in paths: no grant is read again.
	n := "1"
	if _, err := s.SetStorage(ctx, filepath.Join(e.root, "new.html"), "c:n", &n); err != nil {
		t.Fatal(err)
	}
	if ev := next(); !slices.Equal(ev.GetStoragePaths(), []string{filepath.Join(e.root, "new.html")}) || len(ev.GetPaths()) != 0 || ev.GetAll() {
		t.Errorf("storage event = %v", ev)
	}
	bus.Publish[thread.Event](b, thread.Updated{})
	bus.Publish[thread.Event](b, thread.Removed{ID: "t-1"})
	if ev := next(); ev.GetRemovedThread() != "t-1" || len(ev.GetPaths()) != 0 || len(ev.GetStoragePaths()) != 0 {
		t.Errorf("removal event = %v", ev)
	}
}
