package page

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// threadPagesMax bounds the pages walked in one thread's pages directory.
const threadPagesMax = 10000

// ThreadPages are the HTML files in thread id's pages directory under root, which go with
// the thread when it is removed, and what is saved in them (ThreadRemoved).
func ThreadPages(root, id string) []string {
	if root == "" || id == "" || strings.ContainsAny(id, `/\`) {
		return nil
	}
	var out []string
	_ = filepath.WalkDir(filepath.Join(root, id), func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return filepath.SkipDir
		}
		if len(out) >= threadPagesMax {
			return fs.SkipAll
		}
		switch strings.ToLower(filepath.Ext(p)) {
		case ".html", ".htm":
		default:
			return nil
		}
		if d.Type().IsRegular() {
			out = append(out, p)
		}
		return nil
	})
	return out
}

// ThreadRemoved removes the storage of every page in thread id's pages directory, which goes
// with the thread. The storage of a page anywhere else stays: the file is still there for
// its other owners, or for the user to allow. The daemon calls it when the thread is
// removed.
func (s *Store) ThreadRemoved(id string) {
	if s.o.StorageRoot == "" || id == "" || strings.ContainsAny(id, `/\`) {
		return
	}
	var dirs []string
	for _, root := range s.pagesRoots() {
		dirs = append(dirs, filepath.Join(root, id))
	}
	entries, err := os.ReadDir(s.o.StorageRoot)
	if err != nil {
		return
	}
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		dir := filepath.Join(s.o.StorageRoot, e.Name())
		b, err := os.ReadFile(filepath.Join(dir, pathFile))
		if err != nil || !slices.ContainsFunc(dirs, func(d string) bool { return within([]string{d}, string(b)) }) {
			continue
		}
		if err := os.RemoveAll(dir); err != nil {
			s.o.Log.Warn("remove a removed thread's page's storage", "dir", dir, "err", err)
		}
	}
}
