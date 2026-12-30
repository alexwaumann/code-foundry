package page

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestArtifactUse(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.earlier("board.html", sdkPage)
	a := e.access(path)
	doc := ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: a.DocumentID}
	refused := func(d ArtifactDocument) {
		t.Helper()
		if _, _, err := e.s.BeginArtifactUse(ctx, d); !errors.Is(err, ErrRefused) {
			t.Fatalf("accepted %+v: %v", d, err)
		}
	}
	start := func() context.Context {
		t.Helper()
		active, release, err := e.s.BeginArtifactUse(ctx, doc)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(release)
		return active
	}
	refused(ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID})
	refused(ArtifactDocument{Path: a.Path, ArtifactID: "wrong", DocumentID: a.DocumentID})
	refused(ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: "old"})

	// Revoking ends what runs, at once, and trusting the page again revives none of it.
	first, second := start(), start()
	e.changeTrust(path, "untrust")
	refused(doc)
	if len(e.s.active) != 0 {
		t.Fatal("a revocation retained old operations")
	}
	e.changeTrust(path, "trust")
	for _, old := range []context.Context{first, second} {
		if !errors.Is(context.Cause(old), ErrRefused) || !errors.Is(e.s.CheckArtifactUse(old, doc), ErrRefused) {
			t.Fatal("trusting again revived cancelled work")
		}
	}
	refused(doc) // a document from before the revocation
	doc.DocumentID = e.access(path).DocumentID

	current := start()
	e.put(path, sdkPage+"!")
	if err := e.s.CheckArtifactUse(current, doc); !errors.Is(err, ErrRefused) {
		t.Fatalf("a delivery to a view of the old bytes: %v", err)
	}
	refused(doc)
	doc.DocumentID = e.access(path).DocumentID
	if err := e.s.CheckArtifactUse(ctx, doc); err != nil {
		t.Fatal(err)
	}
	e.put(path, "ordinary")
	doc.DocumentID = e.access(path).DocumentID
	refused(doc)
}

// A page in a frame has no document to name: its path is enough while it is trusted, through
// every edit.
func TestFramedPageUse(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	const html = `<script src="/cf/v1/bridge.js"></script>`
	path := e.created("board/index.html", html)
	doc := ArtifactDocument{Path: e.access(path).Path}
	refused := func(d ArtifactDocument) {
		t.Helper()
		if _, _, err := e.s.BeginArtifactUse(ctx, d); !errors.Is(err, ErrRefused) {
			t.Fatalf("accepted %+v: %v", d, err)
		}
	}
	active, release, err := e.s.BeginArtifactUse(ctx, doc)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	held, letGo, err := e.s.HoldArtifact(ctx, doc, "v1")
	if err != nil {
		t.Fatal(err)
	}
	defer letGo()
	e.put(path, html+"edited")
	if err := e.s.CheckArtifactUse(active, doc); err != nil {
		t.Fatalf("after an edit: %v", err)
	}
	if got, ok := e.s.HeldArtifact(doc, "v1"); !ok || got != held {
		t.Fatalf("held %v %v", got, ok)
	}
	e.changeTrust(path, "untrust")
	refused(doc)
	e.changeTrust(path, "trust")
	for _, old := range []context.Context{active, held} {
		if !errors.Is(context.Cause(old), ErrRefused) || !errors.Is(e.s.CheckArtifactUse(old, doc), ErrRefused) {
			t.Fatal("trusting again revived cancelled work")
		}
	}
	if err := e.s.CheckArtifactUse(ctx, doc); err != nil {
		t.Fatalf("trusted again: %v", err)
	}
	other := e.file(e.home, "downloaded.html")
	e.put(other, html)
	refused(ArtifactDocument{Path: e.access(other).Path})
}

// A thread that owns a page gives it nothing: only its trust does.
func TestUntrustedPageWithAnOwner(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "downloaded.html")
	e.put(path, sdkPage)
	for _, how := range []string{Shown, Written} {
		if err := e.s.Record(ctx, "t-a", path, how); err != nil {
			t.Fatal(err)
		}
		a := e.access(path)
		if !a.Owns("t-a") || a.Trusted || a.ArtifactID != "" || a.DocumentID != "" || a.ArtifactSDK || a.DirectPreview {
			t.Fatalf("%s: %+v", how, a)
		}
		if _, err := e.s.Allow(ctx, path); !errors.Is(err, ErrRefused) {
			t.Fatalf("%s: %v", how, err)
		}
		if _, err := e.s.Storage(ctx, path); !errors.Is(err, ErrRefused) {
			t.Fatalf("%s: storage: %v", how, err)
		}
	}
}

// A view is held until its window lets go and the grace is over, or its trust ends. A window that
// holds it again, before its old stream let go or within the grace, holds the same.
func TestHoldArtifact(t *testing.T) {
	e := newEnv(t)
	e.s.o.HoldGrace = time.Hour
	path := e.earlier("board.html", sdkPage)
	a := e.access(path)
	doc := ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: a.DocumentID}
	hold := func(view string) (context.Context, func()) {
		t.Helper()
		active, release, err := e.s.HoldArtifact(t.Context(), doc, view)
		if err != nil {
			t.Fatal(err)
		}
		return active, release
	}
	held := func(view string, want context.Context) {
		t.Helper()
		if got, ok := e.s.HeldArtifact(doc, view); got != want || ok != (want != nil) {
			t.Fatalf("view %q: %v %v, want %v", view, got, ok, want)
		}
	}
	if _, _, err := e.s.HoldArtifact(t.Context(), doc, ""); !errors.Is(err, ErrRefused) {
		t.Fatalf("no view: %v", err)
	}
	if _, _, err := e.s.HoldArtifact(t.Context(), ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: "old"}, "v1"); !errors.Is(err, ErrRefused) {
		t.Fatalf("another document: %v", err)
	}
	held("v1", nil)
	held("", nil)

	first, releaseFirst := hold("v1")
	second, releaseSecond := hold("v2")
	held("v1", first)
	held("v2", second)
	if _, ok := e.s.HeldArtifact(ArtifactDocument{Path: a.Path, ArtifactID: a.ArtifactID, DocumentID: "old"}, "v1"); ok {
		t.Fatal("another document got the view")
	}
	again, releaseAgain := hold("v1")
	if again != first {
		t.Fatal("the window's second stream holds another view")
	}
	releaseFirst()
	releaseFirst()
	if first.Err() != nil {
		t.Fatal("the view ended with the old stream of a window that holds it again")
	}
	releaseAgain()
	if first.Err() != nil {
		t.Fatal("the view ended at once")
	}
	held("v1", first)
	back, releaseBack := hold("v1")
	if back != first {
		t.Fatal("the window that came back within the grace holds another view")
	}
	e.s.storeMu.Lock()
	e.s.o.HoldGrace = time.Millisecond
	e.s.storeMu.Unlock()
	releaseBack()
	<-first.Done()
	if !errors.Is(context.Cause(first), context.Canceled) {
		t.Fatalf("the view ended with %v", context.Cause(first))
	}
	held("v1", nil)
	held("v2", second)

	e.changeTrust(path, "untrust")
	if !errors.Is(context.Cause(second), ErrRefused) {
		t.Fatalf("a view of a page that is not trusted goes on: %v", context.Cause(second))
	}
	held("v2", nil)
	releaseSecond()
	if len(e.s.held) != 0 || len(e.s.active) != 0 {
		t.Fatalf("%d views and %d operations are left", len(e.s.held), len(e.s.active))
	}
}
