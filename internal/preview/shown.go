package preview

import (
	"os"
	"path/filepath"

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
