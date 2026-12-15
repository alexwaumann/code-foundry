package page

import (
	"context"
	"errors"
	"testing"
)

func TestArtifactUse(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.created("board.html", sdkPage)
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
