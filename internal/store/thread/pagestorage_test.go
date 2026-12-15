package thread

import (
	"os"
	"path/filepath"
	"testing"
)

// Removing a thread removes the storage its pages kept before it became each file's.
func TestPageStorageGoesWithTheThread(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "page-storage")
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
}
