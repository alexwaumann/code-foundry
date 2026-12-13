package page

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestArtifactSDKRequiresVerifiedOptIn(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "queue.html")
	const marker = "<!-- cf:artifact -->"
	var previous *string
	var id string
	for _, tc := range []struct {
		html string
		sdk  bool
	}{
		{marker + "<p>hi</p>", true},
		{"<!doctype html>" + marker, false},
		{"\ufeff\n \t" + marker, true},
		{"<p>ordinary preview</p>", false},
	} {
		if err := os.WriteFile(path, []byte(tc.html), 0600); err != nil {
			t.Fatal(err)
		}
		if a := e.access(path); a.ArtifactSDK || a.DirectPreview || a.ArtifactID != "" {
			t.Fatalf("unverified entry enabled SDK: %+v", a)
		}
		if err := e.s.RecordGeneration(ctx, path, id, previous, tc.html); err != nil {
			t.Fatal(err)
		}
		e.open()
		a := e.access(path)
		if a.ArtifactSDK != tc.sdk || a.DirectPreview != !tc.sdk || a.ArtifactID == "" || id != "" && a.ArtifactID != id {
			t.Fatalf("%q after restart: %+v", tc.html, a)
		}
		loaded, data, err := e.s.OpenArtifact(ctx, path, a.DocumentID)
		if err != nil || loaded.ArtifactSDK != tc.sdk || loaded.DirectPreview != a.DirectPreview || string(data) != tc.html {
			t.Fatalf("open: %+v, %v", loaded, err)
		}
		id, previous = a.ArtifactID, &tc.html
	}
}

func TestArtifactDocumentLifetime(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "board.html")
	const original = "<p>hi</p>"
	if err := e.s.RecordGeneration(ctx, path, "", nil, original); err != nil {
		t.Fatal(err)
	}
	// An existing record can already have a decision without a document ID.
	dir := e.s.storageDir(real(t, path))
	old, err := readArtifact(dir)
	if err != nil {
		t.Fatal(err)
	}
	old.DocumentID = ""
	old.Decisions = map[string]bool{"pr.read": true}
	if err := writeArtifact(dir, old); err != nil {
		t.Fatal(err)
	}
	a := e.access(path)
	if a.DocumentID == "" || a.ArtifactID != old.ID {
		t.Fatalf("legacy identity: %+v", a)
	}
	e.open()
	p := e.review(path)
	if p.DocumentID != a.DocumentID || p.Revision != old.Revision {
		t.Fatalf("after restart: %+v", p)
	}
	saved, err := e.s.SetArtifactPermissions(ctx, path, PermissionChange{
		ArtifactID: p.ArtifactID, Revision: p.Revision, Deny: []string{"pr.read"},
	})
	if err != nil || saved.DocumentID != a.DocumentID || saved.Revision == p.Revision {
		t.Fatalf("permission edit: %+v, %v", saved, err)
	}
	alias := filepath.Join(e.home, "board-link.html")
	if err := os.Symlink(path, alias); err != nil {
		t.Fatal(err)
	}
	opened, html, err := e.s.OpenArtifact(ctx, alias, a.DocumentID)
	if err != nil || opened.Path != a.Path || opened.DocumentID != a.DocumentID || string(html) != original {
		t.Fatalf("verified read: %+v, %q, %v", opened, html, err)
	}
	// A -> B -> A on the very same inode must not revive A's old channel.
	previous := original
	for _, text := range []string{"<p>世界</p>", original} {
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		if err := e.s.RecordGeneration(ctx, path, a.ArtifactID, &previous, text); err != nil {
			t.Fatal(err)
		}
		now := e.review(path)
		if now.ArtifactID != a.ArtifactID || now.DocumentID == a.DocumentID || now.Revision == saved.Revision || len(now.Groups) != 1 || now.Groups[0].Decision != "deny" {
			t.Fatalf("edited: %+v", now)
		}
		if _, data, err := e.s.OpenArtifact(ctx, path, a.DocumentID); !errors.Is(err, ErrUnverifiedArtifact) || data != nil {
			t.Fatalf("stale read: %v", err)
		}
		if _, data, err := e.s.OpenArtifact(ctx, path, now.DocumentID); err != nil || string(data) != text {
			t.Fatalf("fresh read: %q %v", data, err)
		}
		previous = text
	}
	if string(html) != original {
		t.Fatal("an edit changed already delivered bytes")
	}
}

func TestOpenArtifact(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "report.html")
	if err := e.s.RecordGeneration(ctx, path, "", nil, "<p>hi</p>"); err != nil {
		t.Fatal(err)
	}
	a := e.access(path)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	for _, tt := range []struct {
		name     string
		ctx      context.Context
		path, id string
		want     error
	}{
		{"empty ID", ctx, path, "", ErrUnverifiedArtifact},
		{"artifact ID", ctx, path, a.ArtifactID, ErrUnverifiedArtifact},
		{"unverified", ctx, e.file(e.home, "copy.html"), a.DocumentID, ErrUnverifiedArtifact},
		{"missing", ctx, filepath.Join(e.home, "missing.html"), a.DocumentID, ErrNotFound},
		{"guarded", ctx, e.file(e.home, "secret/other.html"), a.DocumentID, ErrGuarded},
		{"cancelled", cancelled, path, a.DocumentID, context.Canceled},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if access, body, err := e.s.OpenArtifact(tt.ctx, tt.path, tt.id); !errors.Is(err, tt.want) || body != nil || access.Path != "" {
				t.Fatalf("open: %+v, %d bytes, %v", access, len(body), err)
			}
		})
	}
	if err := os.WriteFile(path, []byte("<p>no</p>"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, body, err := e.s.OpenArtifact(ctx, path, a.DocumentID); !errors.Is(err, ErrUnverifiedArtifact) || body != nil {
		t.Fatalf("same-length edit: %q %v", body, err)
	}
}

type onCapture func()

func (fn onCapture) Write(p []byte) (int, error) {
	fn()
	return len(p), nil
}

func TestArtifactChangedDuringCapture(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "report.html")
	if err := e.s.RecordGeneration(ctx, path, "", nil, "<p>hi</p>"); err != nil {
		t.Fatal(err)
	}
	a := e.access(path)
	dir := e.s.storageDir(a.Path)
	// Simulate the generation change at a deterministic point during
	// the read, without relying on file timestamp granularity.
	change := onCapture(func() {
		doc, err := readArtifact(dir)
		if err != nil {
			t.Fatal(err)
		}
		doc.DocumentID, doc.Revision = "another-document", "another-review"
		if err := writeArtifact(dir, doc); err != nil {
			t.Fatal(err)
		}
	})
	if _, _, err := e.s.verifiedArtifact(ctx, a.Path, a.DocumentID, change); !errors.Is(err, ErrUnverifiedArtifact) {
		t.Fatalf("stale capture: %v", err)
	}
}

func TestArtifactDocumentLimit(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.file(e.home, "large.html")
	text := strings.Repeat("a", MaxArtifactDocument+1)
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.s.RecordGeneration(ctx, path, "", nil, text); err != nil {
		t.Fatal(err)
	}
	a := e.access(path)
	if a.DocumentID == "" || a.DirectPreview {
		t.Fatalf("expected metadata only for large page, got %+v", a)
	}
	if _, body, err := e.s.OpenArtifact(ctx, path, a.DocumentID); !errors.Is(err, ErrArtifactTooLarge) || body != nil {
		t.Fatalf("oversize: %d bytes %v", len(body), err)
	}
}
