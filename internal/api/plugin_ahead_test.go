package api

import (
	"context"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

var aheadFiles = map[string]pack.Asset{"ui/index.html": {MIME: "text/html", Data: []byte("<p>")}}

// Only the window loads a package ahead: it gets the package part of the surface's page, and
// nothing is opened for it.
func TestLoadAhead(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	surfaces.Available["hello/main"] = true
	surfaces.Ahead = func(name, surface string) (*plugin.FrontendPage, error) {
		if name != "hello" || surface != "main" {
			return nil, plugin.ErrFailedPrecondition
		}
		return &plugin.FrontendPage{PackageSession: "pkg-1", Entry: "ui/index.html", Files: aheadFiles}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ahead := func(c codefoundryv1connect.PageServiceClient, surface string) ([]*v1.OpenPageResponse, error) {
		ref := &v1.SurfaceRef{Plugin: "hello", Surface: surface, Ahead: true}
		stream, err := c.Open(ctx, openView(ref))
		if err != nil {
			return nil, err
		}
		var got []*v1.OpenPageResponse
		for stream.Receive() {
			got = append(got, stream.Msg())
		}
		return got, stream.Err()
	}

	// The CLI and a thread (plugin check) have no load ahead.
	if _, err := ahead(surfaceViews(t, h), "main"); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("a load ahead from the CLI: %v", err)
	}
	got, err := ahead(pageBridge(t, h), "main")
	if err != nil || len(got) != 1 {
		t.Fatalf("the window's load ahead: %v, %v", got, err)
	}
	want := &v1.SurfaceView{Frontend: &v1.FrontendPage{PackageSession: "pkg-1", Entry: "ui/index.html", Files: assetsToProto(aheadFiles)}}
	if view := got[0].GetPlugin().GetView(); !proto.Equal(view, want) {
		t.Fatalf("the window's load ahead sent %v", view)
	}
	if surfaces.Watches() != 0 {
		t.Fatal("a load ahead opened the surface")
	}
	if _, err := ahead(pageBridge(t, h), "nope"); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("a load ahead of a surface with no package: %v", err)
	}
}

// A view of a package whose files the window holds comes without them. Only the window's held
// package is heard.
func TestHeldPackage(t *testing.T) {
	h, surfaces, _ := newSurfaceServer(t)
	surfaces.Available["hello/main"] = true
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	send := func(c codefoundryv1connect.PageServiceClient, held string) int {
		t.Helper()
		before := surfaces.Watches() // the count of calls so far: it never goes down
		ref := proto.CloneOf(helloRef)
		ref.HeldPackage = held
		stream, err := c.Open(ctx, openView(ref))
		if err != nil {
			t.Fatal(err)
		}
		defer stream.Close()
		for surfaces.Watches() == before {
			time.Sleep(5 * time.Millisecond)
		}
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: "hello/main/thread:s-1", Version: 1, JSON: []byte(`{"key":"k"}`),
			Frontend: &plugin.FrontendPage{PackageSession: "pkg-1", Entry: "ui/index.html", Files: aheadFiles}}})
		for stream.Receive() {
			if f := stream.Msg().GetPlugin().GetView().GetFrontend(); f != nil {
				if f.GetEntry() != "ui/index.html" || f.GetPackageSession() != "pkg-1" {
					t.Fatalf("frontend %v", f)
				}
				return len(f.GetFiles())
			}
		}
		t.Fatal(stream.Err())
		return 0
	}
	window := pageBridge(t, h)
	if n := send(window, ""); n != 1 {
		t.Errorf("with nothing held, the files: %d", n)
	}
	if n := send(window, "pkg-0"); n != 1 {
		t.Errorf("with another session held, the files: %d", n)
	}
	if n := send(window, "pkg-1"); n != 0 {
		t.Errorf("with this session held, the files came: %d", n)
	}
	if n := send(surfaceViews(t, h), "pkg-1"); n != 1 {
		t.Errorf("the CLI's held package was heard: the files: %d", n)
	}
}
