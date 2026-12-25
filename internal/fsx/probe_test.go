package fsx_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// Probe says what the viewer shows: text, media and a picture or a PDF it can read whole, under
// the home folder; a missing file alone is missing.
func TestProbe(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"a.ts": "hello", "b.pdf": "%PDF-1.4\x00", "c.png": "\x00", "movie.mp4": "\x00", "bad.ts": "x\x00", "archive.zip": "PK", "big.pdf": ""} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Truncate(filepath.Join(root, "big.pdf"), fsx.MaxBinaryReadBytes+1); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "link.txt")); err != nil {
		t.Fatal(err)
	}
	roots := fsx.ReadRoots{Home: root}
	for path, want := range map[string][2]bool{
		"~/a.ts": {true, false}, "~/b.pdf": {true, false}, "~/c.png": {true, false}, "~/movie.mp4": {true, false},
		root: {false, false}, "~/bad.ts": {false, false}, "~/archive.zip": {false, false}, "~/big.pdf": {false, false},
		"~/missing.md": {false, true}, "~/link.txt": {false, false}, outside: {false, false},
	} {
		if viewable, missing := roots.Probe("", path); viewable != want[0] || missing != want[1] {
			t.Errorf("%s: viewable %v, missing %v, want %v", path, viewable, missing, want)
		}
	}
}
