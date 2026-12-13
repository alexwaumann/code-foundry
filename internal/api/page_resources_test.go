package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

type artifactProvider struct {
	reading chan context.Context
	finish  chan struct{}
	events  chan plugin.ResourceSnapshot
}

func (p *artifactProvider) ReadArtifactResource(ctx context.Context, name, args string) plugin.ResourceSnapshot {
	p.reading <- ctx
	// Even a provider that ignores cancellation cannot deliver data late.
	select {
	case <-p.finish:
	case <-time.After(5 * time.Second):
	}
	return plugin.ResourceSnapshot{Data: json.RawMessage(`{"viewer":"me"}`)}
}

func (p *artifactProvider) WatchArtifactResource(ctx context.Context, documentID, name, args string) (<-chan plugin.ResourceSnapshot, error) {
	p.reading <- ctx
	return p.events, nil
}

func TestArtifactResourceDelivery(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	e := newPageEnv(t)
	path := filepath.Join(e.root, "owned.html")
	const content = "<!-- cf:artifact -->board"
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.store.RecordGeneration(ctx, path, "", nil, content); err != nil {
		t.Fatal(err)
	}
	p, err := e.store.ArtifactPermissions(ctx, path, nil)
	if err != nil {
		t.Fatal(err)
	}
	set := func(allow bool) {
		t.Helper()
		c := page.PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision}
		if allow {
			c.Allow = []string{"pr.read"}
		} else {
			c.Deny = []string{"pr.read"}
		}
		p, err = e.store.SetArtifactPermissions(ctx, path, c)
		if err != nil {
			t.Fatal(err)
		}
	}
	provider := &artifactProvider{reading: make(chan context.Context, 4), finish: make(chan struct{}), events: make(chan plugin.ResourceSnapshot, 2)}
	h := NewPage(e.store, e.root, nil).WithResources(provider)
	srv := httptest.NewServer(h.Route().Handler)
	defer srv.Close()
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	q := &v1.ArtifactResourceQuery{Path: path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Resource: "pr.viewer", ArgsJson: "{}"}
	req := connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: q})
	if res, err := client.ReadArtifactResource(ctx, req); connect.CodeOf(err) != connect.CodePermissionDenied || res != nil || len(provider.reading) != 0 {
		t.Fatalf("owner bypassed permission: %v", err)
	}
	set(true)
	for _, tc := range []struct {
		name string
		code connect.Code
	}{
		{"thread.get", connect.CodePermissionDenied}, {"thread.list", connect.CodePermissionDenied},
		{"workspace.list", connect.CodePermissionDenied}, {"project.list", connect.CodePermissionDenied},
		{"thread.archive", connect.CodeInvalidArgument}, {"pr.close", connect.CodeInvalidArgument},
	} {
		other := &v1.ArtifactResourceQuery{Path: path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Resource: tc.name, ArgsJson: "{}"}
		if _, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: other})); connect.CodeOf(err) != tc.code || len(provider.reading) != 0 {
			t.Fatalf("pr.read reached %s: %v", tc.name, err)
		}
	}
	read := make(chan error, 1)
	go func() {
		_, err := client.ReadArtifactResource(ctx, connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: q}))
		read <- err
	}()
	var active context.Context
	select {
	case active = <-provider.reading:
	case <-ctx.Done():
		t.Fatal("missing read")
	}
	set(false)
	set(true)
	close(provider.finish)
	if !errors.Is(context.Cause(active), page.ErrRefused) || connect.CodeOf(<-read) != connect.CodePermissionDenied {
		t.Fatal("delivered after revocation")
	}
	if res, err := client.ReadArtifactResource(ctx, req); err != nil || res.Msg.DataJson != `{"viewer":"me"}` {
		t.Fatalf("regranted read %v", err)
	}
	<-provider.reading
	for _, reason := range []string{"denial", "external edit"} {
		provider.events <- plugin.ResourceSnapshot{Data: json.RawMessage("1")}
		stream, err := client.WatchArtifactResource(ctx, connect.NewRequest(&v1.WatchArtifactResourceRequest{Query: q}))
		if err != nil {
			t.Fatal(err)
		}
		if !stream.Receive() || stream.Msg().DataJson != "1" {
			t.Fatalf("initial: %v", stream.Err())
		}
		live := <-provider.reading
		if reason == "denial" {
			set(false)
			set(true)
		} else {
			if err := os.WriteFile(path, []byte(content+"!"), 0600); err != nil {
				t.Fatal(err)
			}
			provider.events <- plugin.ResourceSnapshot{Data: json.RawMessage("2")}
		}
		if stream.Receive() || connect.CodeOf(stream.Err()) != connect.CodePermissionDenied || live.Err() == nil {
			t.Fatalf("%s: stream still authorized: %v", reason, stream.Err())
		}
		if err := stream.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
