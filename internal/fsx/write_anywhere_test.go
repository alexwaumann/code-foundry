package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A write by etag replaces the file that etag names and nothing else, and its result is the
// next write's etag.
func TestWriteByEtag(t *testing.T) {
	h := newWriteHome(t)
	p := h.file(h.at("proj/a.txt"), "old", 0o644)
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	got, err := h.w.Write(WriteRequest{Path: p, Contents: []byte("new"), Etag: RevisionOf(fi)})
	if err != nil || got.Conflict {
		t.Fatalf("write: %+v, %v", got, err)
	}
	now, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if got.Etag != RevisionOf(now) {
		t.Errorf("etag %s, the file's is %s", got.Etag, RevisionOf(now))
	}
	stale, err := h.w.Write(WriteRequest{Path: p, Contents: []byte("other"), Etag: RevisionOf(fi)})
	if err != nil || !stale.Conflict || stale.Etag != got.Etag {
		t.Fatalf("a stale etag: %+v, %v; want a conflict with %s", stale, err, got.Etag)
	}
	if h.contents(p) != "new" {
		t.Errorf("a conflict wrote: %q", h.contents(p))
	}
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	gone, err := h.w.Write(WriteRequest{Path: p, Contents: []byte("other"), Etag: got.Etag})
	if err != nil || !gone.Conflict || !gone.NotFound {
		t.Fatalf("a file that went: %+v, %v", gone, err)
	}
	for _, req := range []WriteRequest{{Path: p, Etag: got.Etag, Force: true}, {Path: p, Etag: got.Etag, Create: true}} {
		if _, err := h.w.Write(req); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("%+v: %v, want invalid", req, err)
		}
	}
}

// Anywhere reaches outside Root, into .git and into what Protected keeps, and Own alone stops
// it, by where a link leads.
func TestWriteAnywhere(t *testing.T) {
	h := newWriteHome(t)
	own := h.at(".code-foundry")
	for _, d := range []string{filepath.Join(own, "worktrees"), h.at("proj/.git"), h.at("proj/kept")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	h.w.Protected = func(p string) bool { return Within(h.at("proj/kept"), p) }
	h.w.Own = func(p string) bool { return Within(own, p) && !Within(filepath.Join(own, "worktrees"), p) }
	for _, p := range []string{filepath.Join(h.outside, "a.txt"), h.at("proj/.git/info"), h.at("proj/kept/a.txt")} {
		if _, err := h.w.Write(WriteRequest{Path: p, Contents: []byte("x"), Create: true}); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("%s without Anywhere: %v, want refused", p, err)
		}
		got, err := h.w.Write(WriteRequest{Path: p, Contents: []byte("x"), Create: true, Anywhere: true})
		if err != nil || got.Conflict {
			t.Errorf("%s with Anywhere: %+v, %v", p, got, err)
		}
	}
	if got, err := h.w.Write(WriteRequest{Path: filepath.Join(own, "worktrees", "w.txt"), Contents: []byte("x"), Create: true, Anywhere: true}); err != nil || got.Conflict {
		t.Errorf("a worktree in Code Foundry's folder: %+v, %v", got, err)
	}
	token := h.file(filepath.Join(own, "token"), "secret", 0o600)
	h.link(token, h.at("proj/token"))
	for _, p := range []string{token, h.at("proj/token"), filepath.Join(own, "db.sqlite")} {
		if _, err := h.w.Write(WriteRequest{Path: p, Contents: []byte("x"), Create: true, Anywhere: true}); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("%s: %v, want Code Foundry's own data refused", p, err)
		}
	}
	if h.contents(token) != "secret" {
		t.Errorf("the token is %q", h.contents(token))
	}
	look, err := h.w.Lookup(WriteRequest{Path: filepath.Join(h.outside, "a.txt"), Anywhere: true})
	if err != nil || look.NotFound || look.Etag == "" {
		t.Errorf("Lookup anywhere: %+v, %v", look, err)
	}
}
