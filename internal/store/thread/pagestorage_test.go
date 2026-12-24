package thread

import (
	"os"
	"path/filepath"
	"testing"
)

// Removing a thread removes what its pages kept before v0.26.0. The daemon's start removes
// none of it, not even a folder whose thread it does not know.
func TestPageStorageGoesWithTheThread(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "page-storage")
	unknown := filepath.Join(root, "s-unknown", "storage.json")
	if err := os.MkdirAll(filepath.Dir(unknown), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(unknown, []byte(`{"k":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	e := newEnv(t, func(o *Options) { o.PageStorageRoot = root })
	s := e.create(CreateOptions{})
	dir := filepath.Join(root, s.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "storage.json"), []byte(`{"k":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := e.m.Remove(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Errorf("%s after remove: %v", dir, err)
	}
	if _, err := os.Stat(unknown); err != nil {
		t.Errorf("a folder without a thread: %v; want it kept", err)
	}
}
