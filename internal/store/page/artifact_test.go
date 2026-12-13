package page

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestGeneratedArtifactIdentity(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.pages, "t-a/board.html")
	const first = "<p>hi</p>"
	for _, how := range []string{Shown, Written} {
		if err := e.s.Record(ctx, "t-a", path, how); err != nil {
			t.Fatal(err)
		}
		if a := e.access(path); a.ArtifactID != "" {
			t.Fatalf("%s established identity: %+v", how, a)
		}
	}
	if _, err := e.s.SetConsent(ctx, path, true); err != nil {
		t.Fatal(err)
	}
	if e.access(path).ArtifactID != "" {
		t.Fatal("legacy consent established identity")
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, "different"); err == nil {
		t.Fatal("accepted bytes that were never written")
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, first); err != nil {
		t.Fatal(err)
	}
	id := e.access(path).ArtifactID
	if id == "" {
		t.Fatal("missing identity")
	}
	if err := e.s.Record(ctx, "t-b", path, Shown); err != nil {
		t.Fatal(err)
	}
	// The ability to write cf.storage cannot replace the host's record.
	value := `{"id":"fake"}`
	if _, err := e.s.SetStorage(ctx, path, artifactFile, &value); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Exec("DELETE FROM threads"); err != nil {
		t.Fatal(err)
	}
	e.gone["t-a"] = true
	e.open()
	if a := e.access(path); a.ArtifactID != id || a.Owner != "" {
		t.Fatalf("after thread deletion and restart: %+v", a)
	}
	link := filepath.Join(e.home, "alias.html")
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	if e.s.GeneratedID(ctx, link) != id {
		t.Fatal("a symlink to the same page lost its ID")
	}
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	other := e.file(e.home, "copy.html")
	if err := os.Symlink(other, link); err != nil {
		t.Fatal(err)
	}
	if e.access(link).ArtifactID != "" {
		t.Fatal("retargeted symlink inherited identity")
	}
	if err := os.Rename(other, path); err != nil {
		t.Fatal(err)
	}
	if e.access(path).ArtifactID != "" {
		t.Fatal("same bytes in a replacement file inherited identity")
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, first); err != nil {
		t.Fatal(err)
	}
	if got := e.access(path).ArtifactID; got == "" || got == id {
		t.Fatalf("recreated artifact ID = %q", got)
	}
}

func TestArtifactRevision(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "page.html")
	original := "<p>hi</p>"
	if err := e.s.RecordGeneration(ctx, path, "", nil, original); err != nil {
		t.Fatal(err)
	}
	id := e.s.GeneratedID(ctx, path)
	updated := "<p>ok</p>"
	if err := os.WriteFile(path, []byte(updated), 0600); err != nil {
		t.Fatal(err)
	}
	if e.access(path).ArtifactID != "" {
		t.Fatal("changed bytes retained authority")
	}
	if err := e.s.RecordGeneration(ctx, path, "", &original, updated); err == nil {
		t.Fatal("adopted an unobserved edit")
	}
	for _, tt := range []struct{ id, old, fresh string }{
		{"different", original, updated}, {id, "wrong", updated}, {id, original, "wrong"},
	} {
		if err := e.s.RecordGeneration(ctx, path, tt.id, &tt.old, tt.fresh); err == nil {
			t.Errorf("accepted %+v", tt)
		}
	}
	next := filepath.Join(e.home, "save")
	if err := os.WriteFile(next, []byte(updated), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(next, path); err != nil {
		t.Fatal(err)
	}
	if err := e.s.RecordGeneration(ctx, path, id, &original, updated); err != nil {
		t.Fatal(err)
	}
	if got := e.access(path).ArtifactID; got != id {
		t.Fatalf("edit changed identity to %q", got)
	}
	if err := e.s.RecordGeneration(ctx, path, id, &original, updated); err == nil {
		t.Fatal("accepted an out of date parent")
	}
	if err := e.s.RecordGeneration(ctx, e.file(e.home, "secret/file.html"), "", nil, original); !errors.Is(err, ErrGuarded) {
		t.Fatalf("guard: %v", err)
	}
	if err := os.WriteFile(filepath.Join(e.s.storageDir(real(t, path)), artifactFile), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := e.access(path).ArtifactID; got != "" {
		t.Fatal("invalid metadata retained identity")
	}
}
