package fsx

import (
	"cmp"
	"errors"
	"fmt"
	"io/fs"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"

	"golang.org/x/sys/unix"
)

// File writes for the file viewer (FilesystemService.WriteFile) and for file.write, which may
// write anywhere the user can (WriteRequest.Anywhere). Contents are often secrets: they are
// never logged and never go into an error.

const (
	// MaxWriteBytes is the largest write, the most the viewer can have read of a text file.
	MaxWriteBytes = MaxReadBytes
	// newFileMode is the mode of a file Write makes: it may be a secret.
	newFileMode fs.FileMode = 0o600
	// tempPattern is the temp file's name. It is not built from the target's name, which
	// may already be as long as a name can be.
	tempPattern = ".cf-write-*"
)

// ErrNotWritable matches Write's error for a file that cannot be replaced as things stand:
// read-only, locked, or in a folder or volume that takes no writes. Its message says which.
var ErrNotWritable = errors.New("not writable")

// ErrDiskFull matches Write's error when the disk, or the user's quota on it, is full.
var ErrDiskFull = errors.New("disk full")

// WriteRequest is one write. Path and BaseDir are as for ReadFile.
type WriteRequest struct {
	BaseDir, Path string
	Contents      []byte
	// ModifiedAt (unix milliseconds) and Size are what the read saw. Ignored with Force,
	// Create or Etag.
	ModifiedAt, Size int64
	// Etag, when set, is the file's revision (RevisionOf) that the write replaces, in place of
	// ModifiedAt and Size: the etag file.stat and file.read give. Not with Force or Create.
	Etag string
	// Anywhere: the file may be anywhere the user can write (file.write), not only under the
	// Writer's Root: only Own is refused, neither Protected nor Git's own data (.git). A path
	// with ~ still starts at Root.
	Anywhere bool
	// Force writes whatever is there now, and writes a file that is gone anew.
	Force bool
	// Create makes a file that does not exist. Not with Force.
	Create bool
	// Within, when set, is a directory the file a write lands on must be under, symlinks
	// resolved on both: page.export's file stays in the folder it was given.
	Within string
	// Max, when set, is the most Contents may be in place of MaxWriteBytes, which is what the
	// viewer reads: page.export writes a page with its styles and images in it.
	Max int
}

// WriteResult is Write's result.
type WriteResult struct {
	// Path is the absolute, cleaned path asked for (symlinks not followed).
	Path string
	// Conflict: nothing was written, the file is not what the request expected.
	Conflict bool
	// NotFound, with Conflict: no file is at Path, a symlink leading nowhere included.
	NotFound bool
	// Size and ModifiedAt (unix milliseconds) are the file as written, or as found on a
	// Conflict: the next write's baseline.
	Size, ModifiedAt int64
	// Etag is the same file's revision (RevisionOf), the baseline of a write by Etag. Empty
	// for nothing there.
	Etag string
	// Created: the write made the file, as nothing was there.
	Created bool
}

// Writer replaces files under Root (a resolved root, see ResolveRoot).
type Writer struct {
	Root string
	// Protected reports whether a path, absolute with its symlinks resolved, may not be
	// written: what counts is the file a write lands on, so a link in a protected folder
	// to a file outside it may be. Nil: nothing is protected.
	Protected func(path string) bool
	// Own reports, as Protected does, whether a write Anywhere may not land on a path: Code
	// Foundry's own data. Nil: nothing is refused.
	Own func(path string) bool

	// mu makes a check and its write one step, so of two writes from the same baseline
	// the second finds the first's file.
	mu sync.Mutex
	// filling, when set, runs just before the contents go into the temp file named: tests
	// look at what the file is by then.
	filling func(tmp string)
	// staged, when set, runs with the temp file complete and the target not yet touched:
	// tests change the target there, as another process could.
	staged func()
	// resolved, when set, runs with the links resolved and the folder not yet open: tests swap
	// a folder on the way there, as another process could.
	resolved func()
}

// Write writes req.Contents atomically: a temp file in the target's directory, its group
// and mode set before any contents go in and synced, then renamed over the file. The
// existing file's group and mode, setuid, setgid and sticky included, stay; a group the
// user cannot give the temp file costs the group its access instead. A file Write makes
// is 0600.
//
// A file that differs from the request's baseline, or is gone, is a Conflict and nothing
// is written. Force skips the baseline. Create takes a place where nothing is, as O_EXCL
// would: a temp file linked there cannot replace what appeared meanwhile, and neither can
// Force on a file that was gone, so either may still end in a Conflict.
//
// Symlinks are written through. The file they lead to, or a new file's directory, must be
// under Root and clear of Protected, and neither it nor the path asked may be in a
// repository's .git (inGitDir); with Anywhere, it must be clear of Own alone. The folder
// is decided on once it is open, by where the system has it, and the write is made in that
// folder, whatever its path leads to by then. That, a
// directory or anything else that is not a regular file, contents over MaxWriteBytes,
// Create with Force, Etag with either, Create or Force without the file's directory, and
// Force on a symlink leading nowhere (replacing it would drop the link), a name too long or
// holding a NUL wrap ErrInvalidArgument. A symlink loop is a symlink leading nowhere. A
// file with no owner write bit, even with Force, a locked file or folder, and a folder or
// volume that takes no writes are ErrNotWritable errors; a full disk is ErrDiskFull. A
// write macOS's privacy protection refused is an ErrNotPermitted error that says where to
// allow it. No error names the temp file.
func (w *Writer) Write(req WriteRequest) (WriteResult, error) {
	switch {
	case len(req.Contents) > cmp.Or(req.Max, MaxWriteBytes):
		return WriteResult{}, fmt.Errorf("%w: contents are %d bytes, at most %d", ErrInvalidArgument, len(req.Contents), cmp.Or(req.Max, MaxWriteBytes))
	case req.Force && req.Create:
		return WriteResult{}, fmt.Errorf("%w: set force or create, not both", ErrInvalidArgument)
	case req.Etag != "" && (req.Force || req.Create):
		return WriteResult{}, fmt.Errorf("%w: an etag is the file a write replaces, so not with force or create", ErrInvalidArgument)
	case strings.IndexByte(req.Path, 0) >= 0 || strings.IndexByte(req.BaseDir, 0) >= 0:
		return WriteResult{}, fmt.Errorf("%w: the path holds a NUL", ErrInvalidArgument)
	}
	p, err := ResolveReadPath(w.Root, req.BaseDir, req.Path)
	if err != nil {
		return WriteResult{}, err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	t, err := w.locate(p, req.Path, req.Anywhere)
	defer t.close()
	if err == nil {
		err = req.within(t, req.Path)
	}
	if err != nil {
		return WriteResult{}, err
	}
	exists := t.info != nil
	regular := exists && t.info.Mode().IsRegular()
	deadLink := exists && t.info.Mode()&fs.ModeSymlink != 0 // locate resolved the rest
	switch {
	case exists && t.info.IsDir():
		return WriteResult{}, fmt.Errorf("%w: %s is a directory", ErrInvalidArgument, req.Path)
	case exists && !regular && !deadLink:
		return WriteResult{}, fmt.Errorf("%w: %s is not a regular file", ErrInvalidArgument, req.Path)
	case req.Create && exists:
		return conflict(p, t.info), nil
	case regular && t.info.Mode()&0o200 == 0:
		return WriteResult{}, refused(ErrNotWritable, fmt.Sprintf("%s is read-only", p), nil)
	case req.Force && deadLink:
		return WriteResult{}, fmt.Errorf("%w: %s is a symlink that leads nowhere", ErrInvalidArgument, req.Path)
	case !req.Create && !req.Force && !(regular && req.matches(t.info)):
		return conflict(p, t.info), nil
	case t.noDir:
		return WriteResult{}, fmt.Errorf("%w: the directory of %s does not exist", ErrInvalidArgument, req.Path)
	}
	var like fs.FileInfo
	if regular {
		like = t.info
	}
	tmp, written, err := w.stage(t, like, req.Contents)
	if err != nil {
		return WriteResult{}, w.failed(p, t.real, err)
	}
	// Gone already after a rename; after a link, this is what takes its second name away.
	defer func() { _ = t.dir.Remove(tmp) }()
	if w.staged != nil {
		w.staged()
	}
	if !regular {
		switch err := t.dir.Link(tmp, t.name); {
		case errors.Is(err, fs.ErrExist):
			return w.conflictNow(p, t)
		case err != nil:
			return WriteResult{}, w.failed(p, t.real, err)
		}
		made := writeResult(p, written)
		made.Created = true
		return made, nil
	}
	if !req.Force { // again, with the writing done: the file may have changed meanwhile
		cur, err := t.lstat()
		if err != nil {
			return WriteResult{}, w.failed(p, t.real, err)
		}
		if cur == nil || !cur.Mode().IsRegular() || !req.matches(cur) {
			return conflict(p, cur), nil
		}
	}
	if err := t.dir.Rename(tmp, t.name); err != nil {
		return WriteResult{}, w.failed(p, t.real, err)
	}
	return writeResult(p, written), nil
}

// writeResult is the result of a write of p: the file is the temp file that took its name, so
// what that was once written is the file's, its inode too.
func writeResult(p string, written fs.FileInfo) WriteResult {
	return WriteResult{Path: p, Size: written.Size(), ModifiedAt: written.ModTime().UnixMilli(), Etag: RevisionOf(written)}
}

// Lookup is what Write would find for req, writing nothing: the path, NotFound for
// nothing there, else the file's Size and ModifiedAt, the baseline that replaces just that
// file. Its refusals are Write's for a place it would not write: out of reach, Protected,
// outside Within, a directory or anything else that is not a regular file, a symlink
// leading nowhere, a missing directory.
func (w *Writer) Lookup(req WriteRequest) (WriteResult, error) {
	if strings.IndexByte(req.Path, 0) >= 0 || strings.IndexByte(req.BaseDir, 0) >= 0 {
		return WriteResult{}, fmt.Errorf("%w: the path holds a NUL", ErrInvalidArgument)
	}
	p, err := ResolveReadPath(w.Root, req.BaseDir, req.Path)
	if err != nil {
		return WriteResult{}, err
	}
	t, err := w.locate(p, req.Path, req.Anywhere)
	defer t.close()
	if err == nil {
		err = req.within(t, req.Path)
	}
	switch {
	case err != nil:
		return WriteResult{}, err
	case t.noDir:
		return WriteResult{}, fmt.Errorf("%w: the directory of %s does not exist", ErrInvalidArgument, req.Path)
	case t.info == nil:
		return WriteResult{Path: p, NotFound: true}, nil
	case t.info.IsDir():
		return WriteResult{}, fmt.Errorf("%w: %s is a directory", ErrInvalidArgument, req.Path)
	case t.info.Mode()&fs.ModeSymlink != 0: // locate resolved the rest
		return WriteResult{}, fmt.Errorf("%w: %s is a symlink that leads nowhere", ErrInvalidArgument, req.Path)
	case !t.info.Mode().IsRegular():
		return WriteResult{}, fmt.Errorf("%w: %s is not a regular file", ErrInvalidArgument, req.Path)
	}
	return WriteResult{Path: p, Size: t.info.Size(), ModifiedAt: t.info.ModTime().UnixMilli(), Etag: RevisionOf(t.info)}, nil
}

// within refuses a target outside req.Within, which is spelled as the target is: where the
// system has the folder. A target whose directory is missing is refused for that, by the
// caller.
func (r WriteRequest) within(t writeTarget, path string) error {
	if r.Within == "" || t.noDir {
		return nil
	}
	dir, err := folderAt(r.Within)
	if err != nil {
		return fmt.Errorf("%w: %s cannot be read: %w", ErrInvalidArgument, r.Within, err)
	}
	if !Within(dir, t.real) || len(t.real) == len(dir) {
		return fmt.Errorf("%w: %s leads outside %s", ErrInvalidArgument, path, r.Within)
	}
	return nil
}

// matches reports whether fi is the file the request's read saw, compared as ReadFile
// reports it, or by its etag.
func (r WriteRequest) matches(fi fs.FileInfo) bool {
	if r.Etag != "" {
		return RevisionOf(fi) == r.Etag
	}
	return fi.ModTime().UnixMilli() == r.ModifiedAt && fi.Size() == r.Size
}

// writeTarget is where a write lands.
type writeTarget struct {
	// real is where the write lands: the folder where the system has it once open, and the
	// last name. With symlinks, that is the name the last one leads to; a symlink leading
	// nowhere keeps its own. A folder that does not exist leaves the path as asked.
	real string
	// name is real's last name, in dir.
	name string
	// dir is real's folder, open: what a write does there stays in the folder that was
	// checked, whatever its path leads to by then. Nil with noDir.
	dir *os.Root
	// info is what dir holds at name (not followed), nil for nothing.
	info fs.FileInfo
	// noDir: real's directory does not exist.
	noDir bool
}

// close closes t's folder, if it has one open.
func (t writeTarget) close() {
	if t.dir != nil {
		_ = t.dir.Close()
	}
}

// lstat is what t's folder holds at its name now, not followed: nil for nothing.
func (t writeTarget) lstat() (fs.FileInfo, error) {
	fi, err := t.dir.Lstat(t.name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return fi, err
}

// locate resolves p (asked as path), opens the folder it lands in and checks it may be
// written there: under Root, clear of Protected and of .git, or anywhere clear of Own. A
// folder on the way can be swapped for a link at any moment, so the check is of the folder
// that is open, by where the system has it, and the write is made through it. The caller
// closes the target, also after an error.
func (w *Writer) locate(p, path string, anywhere bool) (writeTarget, error) {
	real, err := evalSymlinks(p)
	if errors.Is(err, fs.ErrNotExist) {
		var dir string
		dir, err = evalSymlinks(filepath.Dir(p))
		real = filepath.Join(dir, filepath.Base(p))
		if errors.Is(err, fs.ErrNotExist) {
			return writeTarget{real: p, noDir: true}, w.refuses(p, p, path, anywhere)
		}
	}
	var t writeTarget
	switch {
	case err != nil:
		real = p
	case w.resolved != nil:
		w.resolved()
		fallthrough
	default:
		t, err = openFolder(real)
	}
	switch {
	case errors.Is(err, syscall.ENOTDIR):
		return t, fmt.Errorf("%w: a parent of %s is not a directory", ErrInvalidArgument, path)
	case err != nil:
		return t, w.failed(p, real, err)
	}
	if err := w.refuses(p, t.real, path, anywhere); err != nil || t.noDir {
		return t, err
	}
	t.info, err = t.lstat()
	if err != nil {
		return t, w.failed(p, t.real, err)
	}
	return t, nil
}

// openFolder opens the folder real is in, links on the way followed, and takes real anew from
// where the system has that folder once it is open. A folder that is not there is noDir, with
// real as it was.
func openFolder(real string) (writeTarget, error) {
	dir, name := filepath.Dir(real), filepath.Base(real)
	if dir == real { // the root of the disk, which a write refuses as a directory
		name = "."
	}
	fd, err := noEINTR(func() (int, error) { return unix.Open(dir, folderFlags, 0) })
	if errors.Is(err, fs.ErrNotExist) {
		return writeTarget{real: real, noDir: true}, nil
	}
	if err != nil {
		return writeTarget{}, err
	}
	root, err := rootAt(fd)
	if err != nil {
		return writeTarget{}, err
	}
	t := writeTarget{name: name, dir: root}
	f, err := root.Open(".")
	if err != nil {
		return t, err
	}
	at, err := openedPath(f, dir)
	_ = f.Close()
	t.real = filepath.Join(at, name)
	return t, err
}

// folderAt is where the system has the folder at dir, its links resolved: where it is once
// open, where the system says.
func folderAt(dir string) (string, error) {
	real, err := evalSymlinks(dir)
	if err != nil {
		return "", err
	}
	fd, err := noEINTR(func() (int, error) { return unix.Open(real, folderFlags, 0) })
	if err != nil {
		return "", err
	}
	f := os.NewFile(uintptr(fd), real)
	defer func() { _ = f.Close() }()
	return openedPath(f, real)
}

// refuses is the error for a write that may not land at real (p, asked as path): outside
// Root, in Protected or .git, or with anywhere in Own alone. Nil when it may.
func (w *Writer) refuses(p, real, path string, anywhere bool) error {
	switch {
	case anywhere && w.Own != nil && w.Own(real):
		return fmt.Errorf("%w: %s is Code Foundry's own data, which nothing writes but the app", ErrInvalidArgument, path)
	case anywhere:
	case !Within(w.Root, real):
		return fmt.Errorf("%w: %s is outside your home directory", ErrInvalidArgument, path)
	case w.Protected != nil && w.Protected(real):
		return fmt.Errorf("%w: %s is Code Foundry's own data, which cannot be edited", ErrInvalidArgument, path)
	case inGitDir(p) || inGitDir(real):
		return fmt.Errorf("%w: %s is Git's own data (.git), which cannot be edited", ErrInvalidArgument, path)
	}
	return nil
}

// RealPath is where p leads: its symlinks resolved, also for a file that is not there yet, which
// is its last name in its folder resolved, where a write makes it (as Writer does). A folder that
// is not there leaves p as it is.
func RealPath(p string) string {
	if real, err := evalSymlinks(p); err == nil {
		return real
	}
	if dir, err := evalSymlinks(filepath.Dir(p)); err == nil {
		return filepath.Join(dir, filepath.Base(p))
	}
	return p
}

// evalSymlinks is filepath.EvalSymlinks with a symlink loop as fs.ErrNotExist: a loop
// leads nowhere, as a link to nothing does. EvalSymlinks has no error to tell one by, so
// the kernel is asked.
func evalSymlinks(p string) (string, error) {
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		if _, serr := os.Stat(p); errors.Is(serr, syscall.ELOOP) {
			return "", fs.ErrNotExist
		}
	}
	return real, err
}

// stage writes contents to a new temp file in t's folder and syncs it. It returns the
// file's name there and its info: the size and time are the written file's whatever happens
// to the target's name afterwards. like is the file it will replace, nil for none. Group and
// permission bits go on first, so the file never holds contents with more access than the
// one it replaces. Nothing is left behind on a failure.
func (w *Writer) stage(t writeTarget, like fs.FileInfo, contents []byte) (name string, info fs.FileInfo, err error) {
	f, name, err := createTemp(t.dir) // 0600 until the Chmod
	if err != nil {
		return "", nil, err
	}
	defer func() {
		if err != nil {
			_ = f.Close()
			_ = t.dir.Remove(name)
		}
	}()
	mode := newFileMode
	if like != nil {
		mode = keepGroup(f, like, like.Mode()&(fs.ModePerm|fs.ModeSetuid|fs.ModeSetgid|fs.ModeSticky))
	}
	if err = f.Chmod(mode.Perm()); err != nil {
		return "", nil, err
	}
	if w.filling != nil {
		w.filling(filepath.Join(filepath.Dir(t.real), name))
	}
	if _, err = f.Write(contents); err != nil {
		return "", nil, err
	}
	// A write clears setuid and setgid, so they go on last, sticky with them.
	if mode != mode.Perm() {
		if err = f.Chmod(mode); err != nil {
			return "", nil, err
		}
	}
	if err = f.Sync(); err != nil {
		return "", nil, err
	}
	if info, err = f.Stat(); err != nil {
		return "", nil, err
	}
	if err = f.Close(); err != nil {
		return "", nil, err
	}
	return name, info, nil
}

// createTemp makes a file named by tempPattern in dir, 0600, as os.CreateTemp does: a name
// that is taken, by a link too, is never opened.
func createTemp(dir *os.Root) (*os.File, string, error) {
	prefix, _, _ := strings.Cut(tempPattern, "*")
	for try := 0; ; try++ {
		name := prefix + strconv.FormatUint(uint64(rand.Uint32()), 10)
		f, err := dir.OpenFile(name, os.O_RDWR|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, newFileMode)
		if errors.Is(err, fs.ErrExist) && try < 10000 {
			continue
		}
		return f, name, err
	}
}

// keepGroup gives f the group of like and returns mode to set on it. A new file takes its
// directory's group, so a 0640 secret would otherwise open to that group's members. When
// the group cannot be given, the mode loses the group's access instead of widening it.
func keepGroup(f *os.File, like fs.FileInfo, mode fs.FileMode) fs.FileMode {
	if want, ok := group(like); ok {
		if have, err := f.Stat(); err == nil {
			if got, ok := group(have); ok && got == want {
				return mode
			}
		}
		if f.Chown(-1, want) == nil {
			return mode
		}
	}
	return mode &^ (0o070 | fs.ModeSetgid)
}

// group is fi's group id, when the platform says.
func group(fi fs.FileInfo) (int, bool) {
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, false
	}
	return int(st.Gid), true
}

// conflict is the Conflict result for what is at p: fi, or nil for nothing.
func conflict(p string, fi fs.FileInfo) WriteResult {
	if fi == nil || fi.Mode()&fs.ModeSymlink != 0 {
		return WriteResult{Path: p, Conflict: true, NotFound: true}
	}
	return WriteResult{Path: p, Conflict: true, Size: fi.Size(), ModifiedAt: fi.ModTime().UnixMilli(), Etag: RevisionOf(fi)}
}

// conflictNow is the Conflict result for whatever t's folder holds at its name now.
func (w *Writer) conflictNow(p string, t writeTarget) (WriteResult, error) {
	fi, err := t.lstat()
	if err != nil {
		return WriteResult{}, w.failed(p, t.real, err)
	}
	return conflict(p, fi), nil
}

// writeRefusal is a failed write the user can act on: kind for errors.Is, a message
// written for them, and the cause, kept out of the message since it may name the temp
// file.
type writeRefusal struct {
	kind error
	msg  string
	err  error
}

func (e *writeRefusal) Error() string        { return e.msg }
func (e *writeRefusal) Unwrap() error        { return e.err }
func (e *writeRefusal) Is(target error) bool { return target == e.kind }

func refused(kind error, msg string, err error) error {
	return &writeRefusal{kind: kind, msg: msg, err: err}
}

// failed is the error for a write of p (real once resolved) that err stopped. It is
// worded from the errno alone: err's own text may name the temp file.
func (w *Writer) failed(p, real string, err error) error {
	switch {
	case errors.Is(err, syscall.ENAMETOOLONG):
		return fmt.Errorf("%w: the name of %s is too long", ErrInvalidArgument, p)
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return refused(ErrDiskFull, fmt.Sprintf("the disk is full, so %s was not saved", p), err)
	case errors.Is(err, syscall.EACCES), errors.Is(err, syscall.EROFS):
		return refused(ErrNotWritable, fmt.Sprintf("the folder of %s cannot be written", p), err)
	case isPrivacyDenial(err) && locked(real):
		return refused(ErrNotWritable, fmt.Sprintf("%s is locked: unlock it in Finder's Get Info", p), err)
	case isPrivacyDenial(err) && locked(filepath.Dir(real)):
		return refused(ErrNotWritable, fmt.Sprintf("the folder of %s is locked: unlock it in Finder's Get Info", p), err)
	case isPrivacyDenial(err):
		return notPermitted(w.Root, p, real, writing, err)
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return fmt.Errorf("fsx: write %s: %w", p, errno)
	}
	return fmt.Errorf("fsx: write %s: %w", p, err)
}
