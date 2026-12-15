package page

import (
	"context"
	"errors"
	"testing"
)

func TestArtifactUse(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	original := "<!-- cf:artifact -->board"
	path := e.created("board.html", original)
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
	e.put(path, original+"!")
	if err := e.s.CheckArtifactUse(current, doc, "pr.read"); !errors.Is(err, ErrRefused) {
		t.Fatalf("a delivery to a view of the old bytes: %v", err)
	}
	refused(doc, "pr.read")
	doc.DocumentID = e.review(path).DocumentID
	if err := e.s.CheckArtifactUse(ctx, doc, "pr.read"); err != nil {
		t.Fatal(err)
	}
	e.put(path, "ordinary")
	doc.DocumentID = e.review(path).DocumentID
	refused(doc, "pr.read")
	if e.changeTrust(path, "untrust"); current.Err() == nil || unrelated.Err() == nil || len(e.s.active) != 0 {
		t.Fatal("a revocation retained old operations")
	}
}
