package artifact

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// The artifacts folder has a folder for each thread, named by its id, where the thread makes new
// ones. After that the name says only where a file was made: another thread may link it. So a
// thread's folder goes with the thread only if no artifact is left in it. If one is, the folder
// stays whole, since a page can load what lies beside it, and goes when that artifact does.
//
// A saved artifact whose checkout was removed has a folder of its own, named by its id (missing.go),
// which goes with it.
//
// Files directly in the artifacts folder are the app's own (the welcome page) and stay.

// ThreadRemoved takes off the links of a thread that is gone. What no thread links any more goes,
// unless it is saved, with the folders that then hold no artifact.
func (s *Store) ThreadRemoved(threadID string) {
	s.takeEdits(threadID)
	err := s.change(context.Background(), func(d *draft) error {
		for id, a := range s.recs {
			i := slices.IndexFunc(a.Links, func(l Link) bool { return l.ThreadID == threadID })
			if i < 0 {
				continue
			}
			rec := d.edit(id)
			rec.Links = slices.Delete(rec.Links, i, i+1)
			d.release(id)
		}
		return nil
	})
	if err != nil {
		s.o.Log.Warn("take a removed thread off its artifacts", "thread", threadID, "err", err)
		return // the next start does it: the thread's rows are gone
	}
	s.removeFolders()
}

// removeFolders removes the folders of threads and artifacts that are gone and that hold no artifact.
func (s *Store) removeFolders() {
	if s.o.Root == "" {
		return
	}
	entries, err := os.ReadDir(s.o.Root)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			s.o.Log.Warn("read the artifacts folder", "dir", s.o.Root, "err", err)
		}
		return
	}
	for _, e := range entries {
		id := e.Name()
		switch {
		case !e.IsDir():
		case threadFolder(id):
			if _, ok := s.o.Thread(id); !ok && s.removeFolder(id) && s.o.FolderRemoved != nil {
				s.o.FolderRemoved(id)
			}
		case ownFolder(id):
			if s.Snapshot().Get(id) == nil {
				s.removeFolder(id)
			}
		}
	}
}

// threadFolder reports whether a folder with this name can be a thread's. Anything else in the
// artifacts folder but an artifact's own folder was put there by somebody and is left alone.
func threadFolder(name string) bool { return strings.HasPrefix(name, "s-") }

// ownFolder reports whether a folder with this name can be an artifact's own.
func ownFolder(name string) bool { return strings.HasPrefix(name, "a-") }

// inThreadFolder reports whether the file at path is in a thread's folder.
func (s *Store) inThreadFolder(path string) bool {
	if s.o.Root == "" {
		return false
	}
	root, err := filepath.EvalSymlinks(s.o.Root)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(fsx.OnDiskPath(root), find(path))
	return err == nil && filepath.IsLocal(rel) && threadFolder(rel) && strings.ContainsRune(rel, filepath.Separator)
}

// removeFolder removes the folder of the thread or artifact id unless an artifact is in it. The
// lock keeps an attach of a file in it from coming between the look and the removal.
func (s *Store) removeFolder(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := filepath.Join(s.o.Root, id)
	if slices.ContainsFunc(slices.Collect(maps.Values(s.recs)), inFolder(dir)) {
		return false
	}
	if err := os.RemoveAll(dir); err != nil {
		s.o.Log.Warn("remove a gone thread's folder of artifacts", "dir", dir, "err", err)
		return false
	}
	return true
}

// inFolder reports whether a has a file in dir.
func inFolder(dir string) func(*Artifact) bool {
	inside := []string{dir}
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		inside = append(inside, fsx.OnDiskPath(real))
	}
	return func(a *Artifact) bool {
		return slices.ContainsFunc(a.Files, func(f string) bool {
			return slices.ContainsFunc(inside, func(d string) bool { return fsx.Within(d, f) })
		})
	}
}

// deletedMax bounds the files that DeletedWith finds in one folder.
const deletedMax = 10000

// DeletedWith are the pages, documents and images that removing these threads deletes: those in
// the folders that then belong to no thread and hold no artifact.
func (s *Store) DeletedWith(threads []string) []string {
	if s.o.Root == "" {
		return nil
	}
	var stays, goes []*Artifact
	for _, a := range s.Snapshot().Artifacts {
		if a.Saved || slices.ContainsFunc(a.Links, func(l Link) bool { return !slices.Contains(threads, l.ThreadID) }) {
			stays = append(stays, a)
		} else {
			goes = append(goes, a)
		}
	}
	entries, err := os.ReadDir(s.o.Root)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		id := e.Name()
		switch {
		case !e.IsDir():
			continue
		case threadFolder(id):
			if _, ok := s.o.Thread(id); ok && !slices.Contains(threads, id) {
				continue
			}
		case ownFolder(id):
			if !slices.ContainsFunc(goes, func(a *Artifact) bool { return a.ID == id }) {
				continue
			}
		default:
			continue
		}
		dir := filepath.Join(s.o.Root, id)
		if in := inFolder(dir); !slices.ContainsFunc(stays, in) {
			out = append(out, shownFiles(dir, slices.DeleteFunc(slices.Clone(goes), func(a *Artifact) bool { return !in(a) }))...)
		}
	}
	return out
}

// shownFiles are the pages and documents in dir, and the images there that are artifacts: others are
// parts of a page.
func shownFiles(dir string, artifacts []*Artifact) []string {
	var out []string
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return filepath.SkipDir
		}
		if len(out) >= deletedMax {
			return fs.SkipAll
		}
		if !d.Type().IsRegular() {
			return nil
		}
		if kind, err := KindOf([]string{p}); err != nil || kind == Images && !slices.ContainsFunc(artifacts, func(a *Artifact) bool { return slices.Contains(a.Files, find(p)) }) {
			return nil
		}
		out = append(out, p)
		return nil
	})
	return out
}
