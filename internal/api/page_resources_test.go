package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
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
	h := NewPage(e.store, e.root, nil).WithResources(provider)
	srv := httptest.NewServer(h.Route().Handler)
	defer srv.Close()
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	q := &v1.ArtifactResourceQuery{Path: path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Resource: "pr.viewer", ArgsJson: "{}"}
	// retrust stops trusting the page and trusts it again: what ran is over, and the page
	// loads as another document.
	retrust := func() {
		t.Helper()
		e.trust(t, path, false)
		if _, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: q})); connect.CodeOf(err) != connect.CodePermissionDenied || len(provider.reading) != 0 {
			t.Fatalf("read by an untrusted page: %v", err)
		}
		q.DocumentId = e.trust(t, path, true).DocumentID
	}
	for _, name := range []string{"thread.archive", "pr.close", "companion.status", "layout.get"} {
		other := &v1.ArtifactResourceQuery{Path: path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Resource: name, ArgsJson: "{}"}
		if _, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: other})); connect.CodeOf(err) != connect.CodeInvalidArgument || len(provider.reading) != 0 {
			t.Fatalf("read %s: %v", name, err)
		}
	}
	read := make(chan error, 1)
	first := connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: proto.CloneOf(q)})
	go func() {
		_, err := client.ReadArtifactResource(ctx, first)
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
	if res, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: q})); err != nil || res.Msg.DataJson != `{"viewer":"me"}` {
		t.Fatalf("read once trusted again: %v", err)
	}
	<-provider.reading
	q.Prefetch = true
	if res, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: q})); err != nil || res.Msg.DataJson != "" || !slices.Equal(provider.ahead, []string{"pr.viewer{}"}) {
		t.Fatalf("prefetched %v: %v %v", provider.ahead, res, err)
	}
	q.Prefetch = false
}

// A page in a frame reads by its path.
func TestFramedPageResources(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	e := newPageEnv(t)
	path := e.artifact(t, "board.html", `<script src="/cf/v1/bridge.js"></script>`).Path
	provider := &artifactProvider{reading: make(chan context.Context, 4), finish: make(chan struct{})}
	close(provider.finish)
	srv := httptest.NewServer(NewPage(e.store, e.root, nil).WithResources(provider).Route().Handler)
	defer srv.Close()
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	query := func(view string) *v1.ArtifactResourceQuery {
		return &v1.ArtifactResourceQuery{Path: path, Resource: "pr.viewer", ArgsJson: "{}", ViewId: view}
	}
	read := func() error {
		_, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: query("")}))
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
