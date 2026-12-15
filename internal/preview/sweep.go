package preview

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// Sweep returns Guarded for a list of paths. Guarded looks at every folder above its path and
// at every guarded root again, which is dozens of system calls, and a comparison can have ten
// thousand files. Most of that is the same for all of them.
//
// The shortcut only ever finds that a path is not guarded: its folder is not, and what is at
// the path is not a guarded root itself, a config home, a link of either kind or anything
// unusual. It costs one lstat a file and three a folder. Guarded decides all the rest, so the
// two always agree.
//
// What it returns is for one goroutine, and sees the roots as they were when it was made.
func (f Floor) Sweep() func(path string) bool {
	s := sweep{f: f, roots: f.guards(), dirs: map[string]bool{}}
	return s.guarded
}

type sweep struct {
	f     Floor
	roots []guard
	dirs  map[string]bool // Guarded of each folder above the paths so far
	// linked is f.linkedGuarded, listed for the first path with another link.
	linked []fs.FileInfo
	listed bool
}

func (s *sweep) guarded(p string) bool {
	parent := filepath.Dir(p)
	if parent == p || s.dir(parent) || s.named(p) {
		return s.f.Guarded(p)
	}
	fi, err := os.Lstat(p)
	switch {
	case errors.Is(err, fs.ErrNotExist), errors.Is(err, syscall.ENOTDIR):
		return false // only its name could be guarded
	case err != nil, slices.ContainsFunc(s.roots, func(g guard) bool { return os.SameFile(g.fi, fi) }):
		return s.f.Guarded(p)
	case fi.Mode().IsRegular():
		return links(fi) > 1 && s.linkedTo(fi)
	case fi.IsDir() && !isHome(p):
		return false
	}
	return s.f.Guarded(p)
}

func (s *sweep) dir(p string) bool {
	g, ok := s.dirs[p]
	if !ok {
		g = s.guarded(p)
		s.dirs[p] = g
	}
	return g
}

// named reports whether p is spelled as a guarded root or below one.
func (s *sweep) named(p string) bool {
	within := func(root string) bool { return fsx.Within(root, p) }
	return slices.ContainsFunc(s.f.homes, within) || slices.ContainsFunc(s.f.creds, within)
}

func (s *sweep) linkedTo(fi fs.FileInfo) bool {
	if !s.listed {
		s.linked, s.listed = s.f.linkedGuarded(s.roots), true
	}
	return slices.ContainsFunc(s.linked, func(g fs.FileInfo) bool { return os.SameFile(g, fi) })
}
