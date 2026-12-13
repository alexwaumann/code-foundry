package page

import (
	"context"
	"errors"
	"os"
	"testing"
)

func TestArtifactUse(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "board.html")
	original := "<!-- cf:artifact -->board"
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, original); err != nil {
		t.Fatal(err)
	}
	p := e.review(path)
	doc := ArtifactDocument{Path: p.Path, ArtifactID: p.ArtifactID, DocumentID: p.DocumentID}
	set := func(allow, deny []string) {
		t.Helper()
		var err error
		p, err = e.s.SetArtifactPermissions(ctx, path, PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision, Allow: allow, Deny: deny})
		if err != nil {
			t.Fatal(err)
		}
	}
	refused := func(d ArtifactDocument, group string) {
		t.Helper()
		if _, _, err := e.s.BeginArtifactUse(ctx, d, group); !errors.Is(err, ErrRefused) {
			t.Fatalf("accepted %+v %s: %v", d, group, err)
		}
	}
	refused(doc, "pr.read")
	set([]string{"pr.read", "projects.read"}, nil)
	refused(ArtifactDocument{Path: p.Path, ArtifactID: p.ArtifactID}, "pr.read")
	refused(ArtifactDocument{Path: p.Path, ArtifactID: "wrong", DocumentID: p.DocumentID}, "pr.read")
	refused(ArtifactDocument{Path: p.Path, ArtifactID: p.ArtifactID, DocumentID: "old"}, "pr.read")
	refused(doc, "pr.manage")
	refused(doc, "pr.dashboard")
	start := func(group string) context.Context {
		t.Helper()
		active, release, err := e.s.BeginArtifactUse(ctx, doc, group)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(release)
		return active
	}
	first, second, unrelated := start("pr.read"), start("pr.read"), start("projects.read")
	set(nil, []string{"pr.read"})
	refused(doc, "pr.read")
	set([]string{"pr.read"}, nil)
	for _, old := range []context.Context{first, second} {
		if !errors.Is(context.Cause(old), ErrRefused) || !errors.Is(e.s.CheckArtifactUse(old, doc, "pr.read"), ErrRefused) {
			t.Fatal("regrant revived cancelled work")
		}
	}
	if err := e.s.CheckArtifactUse(unrelated, doc, "projects.read"); err != nil {
		t.Fatal(err)
	}
	current := start("pr.read")
	updated := original + "!"
	if err := os.WriteFile(path, []byte(updated), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.s.CheckArtifactUse(current, doc, "pr.read"); !errors.Is(err, ErrRefused) {
		t.Fatalf("external change: %v", err)
	}
	if err := e.s.RecordGeneration(ctx, path, p.ArtifactID, &original, updated); err != nil {
		t.Fatal(err)
	}
	if current.Err() == nil || unrelated.Err() == nil || len(e.s.active) != 0 {
		t.Fatal("edit retained old operations")
	}
	refused(doc, "pr.read")
	doc.DocumentID = e.review(path).DocumentID
	if err := e.s.CheckArtifactUse(ctx, doc, "pr.read"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("ordinary"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.s.RecordGeneration(ctx, path, p.ArtifactID, &updated, "ordinary"); err != nil {
		t.Fatal(err)
	}
	doc.DocumentID = e.review(path).DocumentID
	refused(doc, "pr.read")
}
