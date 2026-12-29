package preview

import (
	"os"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// Showable reports whether the user may show the file at p (absolute, cleaned), which pages may
// not read, to a plugin's view of one File tab (internal/store/filegrant). A file that holds keys
// or a token may be: the user looks at it there. Of Code Foundry's own data only the files that
// the app itself opens for the user (paths.Shown) may be, in the daemon's own config home, so never
// its token, its ports, its keys or its database, and nothing of another one.
//
// It is a regular file with no other name: a hard link has the contents of another file, which may
// be one that nobody may show. Where p leads decides, by file identity, as for Guarded.
func (f Floor) Showable(p string) bool {
	fi, err := os.Stat(p)
	if err != nil || !fi.Mode().IsRegular() || links(fi) != 1 {
		return false
	}
	real := realPath(p)
	if !f.reaches(real) {
		return false
	}
	if !f.inHomeOutside(p, readable) {
		return true
	}
	return f.shownByApp(real, fi)
}

// ShowablePlace reports whether a file at p (absolute, cleaned) would be in a place that the user
// may show to a plugin's view of a File tab (Showable): within reach, and of Code Foundry's own
// data only at a name that the app opens for the user (paths.Shown). The tab offers Show by it,
// also for a file that is not there yet, and Show works once it is. What Showable asks of the
// file itself, a regular file with no other name that is the very file at its name, is asked when
// the user shows it, and the grant asks it at every read (internal/store/filegrant).
func (f Floor) ShowablePlace(p string) bool {
	place := placeOf(p)
	if !f.reaches(place) {
		return false
	}
	if !f.inHomeOutside(p, readable) && !f.inHomeOutside(place, readable) {
		return true
	}
	return f.shownName(place)
}

// placeOf is where a file at p would be: p with the links on its way resolved, also a link at p
// whose file is not there yet.
func placeOf(p string) string {
	for range 40 {
		if real, err := filepath.EvalSymlinks(p); err == nil {
			return real
		}
		fi, err := os.Lstat(p)
		if err != nil || fi.Mode()&os.ModeSymlink == 0 {
			return fsx.RealPath(p)
		}
		target, err := os.Readlink(p)
		if err != nil {
			return fsx.RealPath(p)
		}
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(p), target)
		}
		p = filepath.Clean(target)
	}
	return p
}

// shownName reports whether real is at a name that the app opens for the user in its own config
// home (paths.Shown), whatever is there.
func (f Floor) shownName(real string) bool {
	for _, pattern := range paths.New(f.homes[0]).Shown() {
		if ok, err := filepath.Match(pattern, real); err == nil && ok {
			return true
		}
	}
	return false
}

// shownByApp reports whether real, the file fi, is one of the files that the app opens for the
// user in its own config home (paths.Shown): by its name there, and by identity with what has
// that name, which is no link.
func (f Floor) shownByApp(real string, fi os.FileInfo) bool {
	for _, pattern := range paths.New(f.homes[0]).Shown() {
		if ok, err := filepath.Match(pattern, real); err != nil || !ok {
			continue
		}
		named, err := os.Lstat(real)
		return err == nil && named.Mode().IsRegular() && os.SameFile(named, fi)
	}
	return false
}
