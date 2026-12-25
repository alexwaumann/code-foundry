package preview

import (
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// openFlags opens without blocking: what is there may be a FIFO by the time it is opened.
const openFlags = os.O_RDONLY | syscall.O_NONBLOCK

// open opens the regular file rel names under e and says where it really is, and whether rel
// named a directory (whose index.html it opened), or fails with ErrNotExist or a read error,
// each a 404. A temp grant goes by what it opened (openTemp). A
// home grant checks first and opens after, with no link allowed on the way: real has none, so
// a link swapped in since the check fails the open. Other users can write in parts of home
// (~/Public/Drop Box), so a swap there is possible.
func open(floor Floor, e entry, rel string) (*os.File, string, bool, error) {
	if floor.inTemp(e.dir) {
		return openTemp(floor, e, rel)
	}
	real, dir, err := resolve(floor, e, rel)
	if err != nil {
		return nil, "", false, err
	}
	f, err := os.OpenFile(real, openFlags|fsx.NoFollowAny, 0)
	if err != nil {
		return nil, "", false, err
	}
	return f, real, dir, nil
}

// resolve maps a request path to the regular file it names under e's dir (a directory's
// index.html, saying so), or ErrNotExist. The file
// must be under home: only a grant in a temp folder serves what lies in one, so a link from
// home into temp, which anything can repoint, is no way to give temp's bytes a home page's URL.
//
// A tree's links are followed only as far as they stay in the tree. A checkout may link a
// folder of its own, but a link that a repository or a thread puts beside a page does not
// let the page read the rest of home. A one-file grant serves the file at its name, wherever
// a link there leads: whoever previewed it could have previewed where it leads, and the page
// reads nothing else through it.
func resolve(floor Floor, e entry, rel string) (string, bool, error) {
	clean := path.Clean("/" + rel)
	p := filepath.Join(e.dir, filepath.FromSlash(clean))
	if !fsx.Within(e.dir, p) {
		return "", false, fs.ErrNotExist
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return "", false, err
	}
	if !fsx.Within(floor.home, real) || floor.Guarded(real) {
		return "", false, fs.ErrNotExist
	}
	if e.file == "" && !InTree(e.dir, real) {
		return "", false, fs.ErrNotExist
	}
	fi, err := os.Stat(real)
	if err != nil {
		return "", false, err
	}
	if fi.IsDir() {
		real, _, err := resolve(floor, e, path.Join(clean, "index.html"))
		return real, true, err
	}
	if !fi.Mode().IsRegular() {
		return "", false, fs.ErrNotExist
	}
	return real, false, nil
}

// InTree reports whether real, a path with its links followed, is in the tree dir, which may
// itself be reached by a link (a folder that moved leaves one with its old name). real has no
// link left, and the open after it takes none, so nothing swapped in since leads elsewhere.
func InTree(dir, real string) bool {
	top, err := filepath.EvalSymlinks(dir)
	return err == nil && fsx.Within(top, real)
}

// openTemp is open for a grant in a temp folder, where anything on the machine can swap a name
// for a link or a FIFO between a check and a read. So it opens first, and every check is on
// the file it holds:
//
//   - The tree is reached without following a link (fsx.OpenTree) and the file through a Root
//     on it, so no link planted or swapped in leads out of the tree. The Root does not follow
//     a link with an absolute target, even one that stays inside.
//   - A one-file grant serves the file at its name and nothing a link there leads to.
//   - The file must be regular once open.
//   - The Floor speaks of paths, so the file's real path must lead to the open file before the
//     Floor is asked. A config home below the tree stays guarded that way, short of a second
//     user racing the Floor's reads in that tree.
//
// Anything refused is ErrNotExist: it may be a stranger's doing, so it is not worth a log line.
func openTemp(floor Floor, e entry, rel string) (*os.File, string, bool, error) {
	root, err := fsx.OpenTree(floor.roots().TempRoot(e.dir), e.dir)
	if err != nil {
		return nil, "", false, fs.ErrNotExist
	}
	defer func() { _ = root.Close() }()
	name := strings.TrimPrefix(path.Clean("/"+rel), "/")
	if name == "" {
		name = "."
	}
	f, fi, err := openIn(root, name)
	dir := err == nil && fi.IsDir() && e.file == ""
	if dir {
		_ = f.Close()
		name = path.Join(name, "index.html")
		f, fi, err = openIn(root, name)
	}
	if err != nil {
		return nil, "", false, fs.ErrNotExist
	}
	real, ok := "", fi.Mode().IsRegular() && (e.file == "" || atName(root, name, fi))
	if ok {
		real, ok = realOf(floor, filepath.Join(e.dir, filepath.FromSlash(name)), fi)
	}
	if !ok {
		_ = f.Close()
		return nil, "", false, fs.ErrNotExist
	}
	return f, real, dir, nil
}

// openIn opens name in root and stats what it opened.
func openIn(root *os.Root, name string) (*os.File, fs.FileInfo, error) {
	f, err := root.OpenFile(name, openFlags, 0)
	if err != nil {
		return nil, nil, err
	}
	fi, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	return f, fi, nil
}

// atName reports whether the file fi is at name itself, not behind a link there. A Root
// follows links, so this is asked after the open: a link swapped for a file since then is a
// different file.
func atName(root *os.Root, name string, fi fs.FileInfo) bool {
	at, err := root.Lstat(name)
	return err == nil && at.Mode().IsRegular() && os.SameFile(at, fi)
}

// realOf is where p leads, if that is the open file fi and the Floor does not guard it.
func realOf(floor Floor, p string, fi fs.FileInfo) (string, bool) {
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return "", false
	}
	at, err := os.Stat(real)
	if err != nil || !os.SameFile(at, fi) || floor.Guarded(real) {
		return "", false
	}
	return real, true
}
