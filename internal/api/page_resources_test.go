package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

type artifactProvider struct {
	reading chan context.Context
	finish  chan struct{}
	ahead   []string
}

func (p *artifactProvider) PrefetchArtifactResource(_ context.Context, name, args string) error {
	p.ahead = append(p.ahead, name+args)
	return nil
}

func (p *artifactProvider) ReadArtifactResource(ctx context.Context, name, args string, _ ...string) plugin.ResourceSnapshot {
	p.reading <- ctx
	// Even a provider that ignores cancellation cannot deliver data late.
	select {
	case <-p.finish:
	case <-time.After(5 * time.Second):
	}
	return plugin.ResourceSnapshot{Data: json.RawMessage(`{"viewer":"me"}`)}
}

func (p *artifactProvider) WatchArtifactResources(context.Context, string) (*plugin.PageWatches, error) {
	return nil, plugin.ErrFailedPrecondition
}

// pageReadsOf serves h's page reads (Invoke with a page) and read ahead (PrefetchResource with a
// page) to the window.
func pageReadsOf(t *testing.T, h *Page) (codefoundryv1connect.CommandServiceClient, codefoundryv1connect.PluginServiceClient) {
	t.Helper()
	mux := http.NewServeMux()
	for _, r := range []Route{NewCommand(command.NewRegistry()).WithPageReads(h).Route(), NewPlugin(nil).WithPages(h).Route()} {
		mux.Handle(r.Path, asWindow(r.Handler))
	}
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL), codefoundryv1connect.NewPluginServiceClient(srv.Client(), srv.URL)
}

// htmlRead is an HTML page's read of name, as the window sends it.
func htmlRead(ref *v1.PageRef, name, args string) *connect.Request[v1.InvokeCommandRequest] {
	return connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Page: ref, ArgsJson: args})
}

func TestArtifactResourceDelivery(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	e := newPageEnv(t)
	const content = "<!-- cf:artifact v1 -->board"
	p := e.artifact(t, "board.html", content)
	path := p.Path
	// The thread that owns it lends it nothing: only its trust counts.
	if err := e.store.Record(ctx, "t-1", path, page.Shown); err != nil {
		t.Fatal(err)
	}
	provider := &artifactProvider{reading: make(chan context.Context, 4), finish: make(chan struct{})}
	client, ahead := pageReadsOf(t, NewPage(e.store, e.root, nil).WithResources(provider))
	ref := htmlRef(path, p.ArtifactID, p.DocumentID)
	// retrust stops trusting the page and trusts it again: what ran is over, and the page
	// loads as another document.
	retrust := func() {
		t.Helper()
		e.trust(t, path, false)
		if _, err := client.Invoke(ctx, htmlRead(ref, "pr.list", "{}")); connect.CodeOf(err) != connect.CodePermissionDenied || len(provider.reading) != 0 {
			t.Fatalf("read by an untrusted page: %v", err)
		}
		ref.GetHtml().DocumentId = e.trust(t, path, true).DocumentID
	}
	for _, name := range []string{"thread.archive", "pr.close", "plugin.open", "thread.wait"} {
		if _, err := client.Invoke(ctx, htmlRead(ref, name, "{}")); connect.CodeOf(err) != connect.CodeInvalidArgument || len(provider.reading) != 0 {
			t.Fatalf("read %s: %v", name, err)
		}
	}
	read := make(chan error, 1)
	first := htmlRead(proto.CloneOf(ref), "pr.list", "{}")
	go func() {
		_, err := client.Invoke(ctx, first)
		read <- err
	}()
	var active context.Context
	select {
	case active = <-provider.reading:
	case <-ctx.Done():
		t.Fatal("missing read")
	}
	retrust()
	close(provider.finish)
	if !errors.Is(context.Cause(active), page.ErrRefused) || connect.CodeOf(<-read) != connect.CodePermissionDenied {
		t.Fatal("delivered after revocation")
	}
	if res, err := client.Invoke(ctx, htmlRead(ref, "pr.list", "{}")); err != nil || res.Msg.ResultJson != `{"viewer":"me"}` {
		t.Fatalf("read once trusted again: %v", err)
	}
	<-provider.reading
	q := &v1.PrefetchResourceRequest{Resource: "pr.list", ArgsJson: "{}", Page: ref}
	if _, err := ahead.PrefetchResource(ctx, connect.NewRequest(q)); err != nil || !slices.Equal(provider.ahead, []string{"pr.list{}"}) {
		t.Fatalf("prefetched %v: %v", provider.ahead, err)
	}
	// A name that the page may not read is refused ahead as it would be read, and read nothing.
	q.Resource = "thread.archive"
	if _, err := ahead.PrefetchResource(ctx, connect.NewRequest(q)); connect.CodeOf(err) != connect.CodeInvalidArgument || len(provider.ahead) != 1 {
		t.Fatalf("prefetched %v: %v", provider.ahead, err)
	}
}

// A page in a frame reads by its path.
func TestFramedPageResources(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	e := newPageEnv(t)
	path := e.artifact(t, "board.html", `<script src="/cf/v1/bridge.js"></script>`).Path
	provider := &artifactProvider{reading: make(chan context.Context, 4), finish: make(chan struct{})}
	close(provider.finish)
	client, _ := pageReadsOf(t, NewPage(e.store, e.root, nil).WithResources(provider))
	read := func() error {
		_, err := client.Invoke(ctx, htmlRead(htmlRef(path, "", ""), "pr.list", "{}"))
		return err
	}
	if err := read(); err != nil {
		t.Fatal(err)
	}
	<-provider.reading
	e.trust(t, path, false)
	if err := read(); connect.CodeOf(err) != connect.CodePermissionDenied || len(provider.reading) != 0 {
		t.Fatalf("read by an untrusted page: %v", err)
	}
}

// A page's read takes its arguments as the page gave them and its context from its page: a call
// that also sends the command line's arguments, a context or a yes is wrong, and is refused rather
// than have them ignored. The page's arguments go with a page only.
func TestAPageReadTakesNothingElse(t *testing.T) {
	e := newPageEnv(t)
	provider := &artifactProvider{reading: make(chan context.Context, 4), finish: make(chan struct{})}
	close(provider.finish)
	client, ahead := pageReadsOf(t, NewPage(e.store, e.root, nil).WithResources(provider))
	ref := htmlRef(filepath.Join(e.root, "trusted.html"), "", "")
	for name, q := range map[string]*v1.InvokeCommandRequest{
		"arguments": {Name: "pr.list", Page: ref, Args: map[string]string{"repo": "o/r"}},
		"a context": {Name: "pr.list", Page: ref, Context: &v1.UiContext{ActiveThreadId: "t-1"}},
		"a yes":     {Name: "pr.list", Page: ref, Yes: true},
		"no page":   {Name: "pr.list", ArgsJson: "{}"},
	} {
		if _, err := client.Invoke(t.Context(), connect.NewRequest(q)); connect.CodeOf(err) != connect.CodeInvalidArgument || len(provider.reading) != 0 {
			t.Errorf("a read with %s: %v", name, err)
		}
	}
	q := &v1.PrefetchResourceRequest{Resource: "pr.list", ArgsJson: "{}", Page: ref, ThreadId: "t-1"}
	if _, err := ahead.PrefetchResource(t.Context(), connect.NewRequest(q)); connect.CodeOf(err) != connect.CodeInvalidArgument || len(provider.ahead) != 0 {
		t.Errorf("a read ahead with a thread: %v", err)
	}
}
