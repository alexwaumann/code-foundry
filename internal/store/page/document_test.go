package page

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestArtifactSDKFollowsTheEntry(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := e.file(e.home, "queue.html")
	const marker = "<!-- cf:artifact -->"
	e.put(path, marker)
	if a := e.access(path); a.ArtifactSDK {
		t.Fatalf("the marker enabled the SDK: %+v", a)
	}
	if err := e.s.RecordCreation(ctx, path); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		html string
		sdk  bool
	}{
		{marker + "<p>hi</p>", true},
		{"<!doctype html>" + marker, false},
		{"\ufeff\n \t" + marker, true},
		{"<p>ordinary preview</p>", false},
	} {
		e.put(path, tc.html)
		a := e.access(path)
		if a.ArtifactSDK != tc.sdk || a.DirectPreview != !tc.sdk || a.ArtifactID == "" {
			t.Fatalf("%q: %+v", tc.html, a)
		}
		loaded, data, err := e.s.OpenArtifact(ctx, path, a.DocumentID)
		if err != nil || loaded.ArtifactSDK != tc.sdk || loaded.DirectPreview != a.DirectPreview || string(data) != tc.html {
			t.Fatalf("open: %+v, %v", loaded, err)
		}
	}
}

func TestDocumentSurvivesPermissionChanges(t *testing.T) {
	e := newEnv(t)
	path := e.created("board.html", "<p>hi</p>")
	p := e.review(path)
	saved, err := e.s.SetArtifactPermissions(t.Context(), path, PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision, Deny: []string{"pr.read"}})
	if err != nil || saved.DocumentID != p.DocumentID || saved.Revision == p.Revision {
		t.Fatalf("permission change: %+v, %v", saved, err)
	}
	alias := filepath.Join(e.home, "board-link.html")
	if err := os.Symlink(path, alias); err != nil {
		t.Fatal(err)
	}
	opened, html, err := e.s.OpenArtifact(t.Context(), alias, p.DocumentID)
	if err != nil || opened.Path != p.Path || opened.DocumentID != p.DocumentID || string(html) != "<p>hi</p>" {
		t.Fatalf("read: %+v, %q, %v", opened, html, err)
	}
}

func TestOpenArtifact(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	path := e.created("report.html", "<p>hi</p>")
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
		{"untrusted", ctx, e.file(e.home, "copy.html"), a.DocumentID, ErrUnverifiedArtifact},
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

// A page that outgrows the ceiling keeps its trust and has no document to serve.
func TestArtifactDocumentLimit(t *testing.T) {
	e := newEnv(t)
	path := e.created("large.html", "<p>hi</p>")
	small := e.access(path)
	if err := os.Truncate(path, MaxArtifactDocument+1); err != nil {
		t.Fatal(err)
	}
	a := e.access(path)
	if a.ArtifactID != small.ArtifactID || a.TrustState != "" || a.DocumentID != "" || a.DirectPreview {
		t.Fatalf("large page: %+v", a)
	}
	if _, body, err := e.s.OpenArtifact(t.Context(), path, small.DocumentID); !errors.Is(err, ErrArtifactTooLarge) || body != nil {
		t.Fatalf("oversize: %d bytes %v", len(body), err)
	}
	e.put(path, "<p>hi</p>")
	if a := e.access(path); a.DocumentID != small.DocumentID || !a.DirectPreview {
		t.Fatalf("small again: %+v", a)
	}
}
