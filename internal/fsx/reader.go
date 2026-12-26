package fsx

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// ErrRefused marks a file that a Reader's callers may not read, though the File tab shows it.
// It is an ErrInvalidArgument too. A page gets it as "invalid" and knows it by "may not be read"
// (the file viewer's gallery says how to see the file then): TestRefusedWords keeps those words.
var ErrRefused = fmt.Errorf("%w: keys and Code Foundry's own data may not be read", ErrInvalidArgument)

// Reader reads files by ReadFile's rules for callers who may not have all of them: the pages
// of plugins and the pages the user trusts. Whatever reads a file for a page goes through
// Stat or Open.
type Reader struct {
	Roots ReadRoots
	// Refused reports whether nobody may read the file at path (absolute, cleaned), by the
	// file a symlink leads to.
	Refused func(path string) bool
	// Sweep returns Refused for many paths asked one after another at about the same time.
	// It remembers what it has seen of their folders, so it is used for one list and dropped.
	Sweep func() func(path string) bool
}

// Check is ErrRefused for a path (absolute, cleaned) that nobody may read.
func (r Reader) Check(path string) error { return refusal(r.Refused, path) }

// CheckEach is Check for a long list of paths, as Sweep is Refused.
func (r Reader) CheckEach() func(path string) error {
	refused := r.Sweep()
	return func(path string) error { return refusal(refused, path) }
}

// Hidden returns whether even the name of what is at a path is left out of a list for r's
// callers: because it may not be read, or because it is a link that leads out of the roots.
// Like CheckEach it is used for one list, in one goroutine, and dropped.
func (r Reader) Hidden() func(path string) bool {
	refused := r.Sweep()
	return func(path string) bool {
		if refused(path) {
			return true
		}
		real, err := filepath.EvalSymlinks(path)
		return err == nil && !r.Roots.Allows(real)
	}
}

func refusal(refused func(string) bool, path string) error {
	if refused(path) {
		return fmt.Errorf("%w: %s", ErrRefused, path)
	}
	return nil
}

// CheckOpen is Check for the file that was opened at path, by the path the system has for it,
// since what a path leads to can be swapped between a check and the open. It is
// fs.ErrNotExist for a file that was deleted since.
func (r Reader) CheckOpen(f *os.File, path string) error {
	opened, err := openedPath(f, path)
	if err == nil && r.Refused(opened) {
		err = ErrRefused
	}
	if err != nil {
		return fmt.Errorf("%w: %s", err, path)
	}
	return nil
}

// Resolve makes path absolute and clean. "~" is the home folder at the start of path and of
// base, which a relative path needs.
func (r Reader) Resolve(base, path string) (string, error) {
	if strings.ContainsRune(base+path, 0) {
		return "", fmt.Errorf("%w: a path has no NUL", ErrInvalidArgument)
	}
	if base != "" {
		dir, err := ResolveReadPath(r.Roots.Home, "", base)
		if err != nil {
			return "", fmt.Errorf("%w: base %q is not absolute", ErrInvalidArgument, base)
		}
		base = dir
	}
	p, err := ResolveReadPath(r.Roots.Home, base, path)
	if err != nil {
		if path == "" {
			return "", err
		}
		return "", fmt.Errorf("%w: the relative path %q needs a base", ErrInvalidArgument, path)
	}
	return p, nil
}

// Stat is what ReadFile says of path (from Resolve) without reading it: no Contents, and
// Binary is not set. MIMEType is "" for a folder and a file that could not be opened to tell.
func (r Reader) Stat(path string) (FileContents, error) {
	out, err := r.look(path)
	if err != nil || out.NotFound || out.IsDir {
		return out, err
	}
	if t, named := mimeByName(path); named {
		out.MIMEType = t
		return out, nil
	}
	f, _, err := r.Open(path)
	if err != nil || f == nil {
		return out, nil // what Stat saw stays true
	}
	defer func() { _ = f.Close() }()
	out.MIMEType = MIMEOf(f, path)
	return out, nil
}

// MIMEOf is the MIME type of f, opened at path: by the name, else by its first bytes, and ""
// if those cannot be read.
func MIMEOf(f io.ReaderAt, path string) string {
	if t, ok := mimeByName(path); ok {
		return t
	}
	head := make([]byte, BinarySniff)
	n, err := f.ReadAt(head, 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return ""
	}
	return DetectMIME(path, head[:n])
}

// look is ReadRoots.look for a caller who may be refused. A path below what is a file now is
// missing like any other, and so is one that goes away meanwhile.
func (r Reader) look(path string) (FileContents, error) {
	if err := r.Check(path); err != nil {
		return FileContents{}, err
	}
	out, err := r.Roots.look("", path)
	if (errors.Is(err, syscall.ENOTDIR) || errors.Is(err, fs.ErrNotExist)) && r.Roots.Allows(path) {
		return FileContents{Path: path, NotFound: true, OutsideHome: r.Roots.outsideHome(path, path)}, nil
	}
	return out, err
}

// Open opens the file at path (from Resolve). A missing path and a folder come back as
// NotFound or IsDir with no file, and anything else that is no regular file is an error, as
// for ReadFile. The caller closes the file.
//
// What the path leads to can be swapped between a check and the open, so the check that
// counts is made on the open file, by the path the system has for it.
func (r Reader) Open(path string) (*os.File, FileContents, error) {
	for try := 1; ; try++ {
		f, out, err := r.open(path)
		// A file that was deleted once it was open may have no path to check. Most often
		// another has just taken its place.
		if errors.Is(err, fs.ErrNotExist) && try < 5 {
			continue
		}
		return f, out, err
	}
}

func (r Reader) open(path string) (*os.File, FileContents, error) {
	out, err := r.look(path)
	if err != nil || out.NotFound || out.IsDir {
		return nil, out, err
	}
	out, f, err := r.Roots.openSeen(out, path)
	if err != nil || f == nil {
		return nil, out, err
	}
	opened, err := openedPath(f, out.RealPath)
	if err == nil && (!r.Roots.Allows(opened) || r.Refused(opened)) {
		err = ErrRefused
	}
	if err != nil {
		_ = f.Close()
		return nil, FileContents{}, fmt.Errorf("%w: %s", err, path)
	}
	return f, out, nil
}

// Unchanged reports whether f, which Open returned with c, still has the revision it had
// then and is still what c's path leads to.
func (c FileContents) Unchanged(f *os.File) bool {
	held, err := f.Stat()
	if err != nil || RevisionOf(held) != c.Revision {
		return false
	}
	now, err := os.Stat(c.Path)
	return err == nil && RevisionOf(now) == c.Revision
}

// RevisionOf is a string that is another one after every change of the file fi is about:
// its size, when it was modified to the nanosecond, and its inode, as an editor may save by
// renaming a new file over the old one. Callers compare it and nothing more.
func RevisionOf(fi fs.FileInfo) string {
	var inode uint64
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		inode = st.Ino
	}
	return strconv.FormatInt(fi.Size(), 36) + "." + strconv.FormatInt(fi.ModTime().UnixNano(), 36) + "." + strconv.FormatUint(inode, 36)
}
