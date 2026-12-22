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
	const marker = "<!-- cf:artifact v1 -->"
	copied := e.file(e.home, "copy.html")
	e.put(copied, marker)
	if a := e.access(copied); a.ArtifactSDK {
		t.Fatalf("the marker enabled the SDK: %+v", a)
	}
	path := e.earlier("queue.html", marker)
	for _, tc := range []struct {
		html string
		sdk  bool
	}{
		{marker + "<p>hi</p>", true},
		{"<!-- cf:artifact --><p>of an earlier contract</p>", true},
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

// No new self-contained pages are taken: what a thread creates from now on is an ordinary page,
// whatever its first line says, wherever it lies. One from before stays what it was, and so does
// one that the user trusts by hand.
func TestTakesSelfContained(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	inPages := func(name string) string { return e.file(e.pages, "t-a/"+name) }
	create := func(path string) string {
		t.Helper()
		if err := e.s.RecordCreation(ctx, path); err != nil {
			t.Fatal(err)
		}
		return path
	}
	record := func(path, how string) string {
		t.Helper()
		if err := e.s.Record(ctx, "t-a", path, how); err != nil {
			t.Fatal(err)
		}
		return path
	}
	for _, tt := range []struct {
		name, path string
		takes, sdk bool
	}{
		{"from before", e.earlier("before.html", sdkPage), true, true},
		{"from before, created again", create(e.earlier("again.html", sdkPage)), true, true},
		{"new", e.created("new.html", sdkPage), false, false},
		{"new, then shown", record(e.created("shown.html", sdkPage), Shown), false, false},
		{"new in the thread's pages directory", record(create(inPages("new.html")), Written), false, false},
		{"from before in the pages directory", record(inPages("before.html"), Written), true, true},
		{"from before there, created again", create(record(inPages("again.html"), Written)), true, true},
		{"there, from a shell", inPages("shell.html"), false, true},
		{"trusted by the user", e.trusted("copied.html", sdkPage), true, true},
		{"no thread's and not trusted", e.file(e.home, "plain.html"), false, false},
		{"a thread showed it before", record(e.file(e.home, "known.html"), Shown), true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e.put(tt.path, sdkPage)
			takes, err := e.s.TakesSelfContained(ctx, tt.path)
			if err != nil || takes != tt.takes {
				t.Errorf("takes = %t, %v, want %t", takes, err, tt.takes)
			}
			a := e.access(tt.path)
			if a.ArtifactSDK != tt.sdk || a.DirectPreview != (a.Trusted && !tt.sdk) {
				t.Errorf("%+v", a)
			}
		})
	}
	if _, err := e.s.TakesSelfContained(ctx, filepath.Join(e.home, "gone.html")); !errors.Is(err, ErrNotFound) {
		t.Errorf("no file: %v", err)
	}
}

func TestDocumentByAlias(t *testing.T) {
	e := newEnv(t)
	path := e.created("board.html", "<p>hi</p>")
	a := e.access(path)
	alias := filepath.Join(e.home, "board-link.html")
	if err := os.Symlink(path, alias); err != nil {
		t.Fatal(err)
	}
	opened, html, err := e.s.OpenArtifact(t.Context(), alias, a.DocumentID)
	if err != nil || opened.Path != a.Path || opened.DocumentID != a.DocumentID || string(html) != "<p>hi</p>" {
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
	if a.ArtifactID != small.ArtifactID || !a.Trusted || a.DocumentID != "" || a.DirectPreview {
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
