//go:build darwin

package artifact

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

// The calls that keep and set back an artifact's files without a link on the way. A record names
// its files with their links resolved, so a link that is there now was put there since, and is no
// way to another file: every open refuses one anywhere in the path (O_NOFOLLOW_ANY), and what is
// written beside a file is named from a folder that was opened that way.

// openNoLink opens the file at path for reading. A FIFO does not hold the open.
func openNoLink(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_NOFOLLOW_ANY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(fd), path), nil
}

// openDir opens the folder at path for the calls below.
func openDir(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW_ANY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(fd), path), nil
}

// cloneTo makes a file at dst that is a clone of src, which costs no room until one of them
// changes. false: the volumes differ, or this one cannot, and the caller copies.
func cloneTo(src *os.File, dst string) (bool, error) {
	err := unix.Fclonefileat(int(src.Fd()), unix.AT_FDCWD, dst, unix.CLONE_NOFOLLOW|unix.CLONE_NOOWNERCOPY)
	switch {
	case err == nil:
		return true, nil
	case errors.Is(err, unix.EXDEV), errors.Is(err, unix.ENOTSUP), errors.Is(err, unix.EINVAL):
		return false, nil
	}
	return false, &os.PathError{Op: "clone", Path: dst, Err: err}
}

// createIn makes a new file called name in dir, 0600, where nothing is.
func createIn(dir *os.File, name string) (*os.File, error) {
	fd, err := unix.Openat(int(dir.Fd()), name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return nil, &os.PathError{Op: "create", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), name), nil
}

// openIn opens the file called name in dir for reading.
func openIn(dir *os.File, name string) (*os.File, error) {
	fd, err := unix.Openat(int(dir.Fd()), name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), name), nil
}

// lstatIn is what is called name in dir, not followed; nil for nothing.
func lstatIn(dir *os.File, name string) (*unix.Stat_t, error) {
	var st unix.Stat_t
	err := unix.Fstatat(int(dir.Fd()), name, &st, unix.AT_SYMLINK_NOFOLLOW)
	if errors.Is(err, unix.ENOENT) {
		return nil, nil
	}
	if err != nil {
		return nil, &os.PathError{Op: "lstat", Path: name, Err: err}
	}
	return &st, nil
}

// swapIn exchanges the files called a and b in dir. A volume that can (APFS) does it at once, and
// nobody sees neither. Others (HFS+, many network volumes) cannot, and get swapByRenames.
func swapIn(dir *os.File, a, b string) error {
	var err error = unix.ENOTSUP
	if !renamesOnly {
		err = unix.RenameatxNp(int(dir.Fd()), a, int(dir.Fd()), b, unix.RENAME_SWAP)
	}
	switch {
	case err == nil:
		return nil
	case errors.Is(err, unix.ENOTSUP), errors.Is(err, unix.EINVAL):
		return swapByRenames(dir, a, b)
	}
	return &os.PathError{Op: "swap", Path: b, Err: err}
}

// renamesOnly makes swapIn act as on a volume that cannot swap, for the tests: an APFS folder is
// all they have.
var renamesOnly bool

// swapByRenames exchanges a and b with three renames, each only where nothing is: b goes aside,
// a takes its place, and what was at b becomes a. So b is missing for as long, and a writer that
// has b open writes on into what ends up at a, as with a swap. A file that comes at b meanwhile
// stays, and so does what b held, beside it: the error says where. A stop half way leaves
// a+asideSuffix, which the next start puts back, or keeps (recoverSwap).
func swapByRenames(dir *os.File, a, b string) error {
	aside := a + asideSuffix
	if err := placeIn(dir, b, aside); err != nil {
		if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EINVAL) {
			return fmt.Errorf("the volume of %s cannot rename a file only where none is, which going back needs: %w", b, err)
		}
		return err
	}
	if err := placeIn(dir, a, b); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("%s was written again while it was being set back, and stays as written; what it held before is in %s beside it: %w", b, aside, err)
		}
		if perr := placeIn(dir, aside, b); perr != nil {
			return fmt.Errorf("%w; what %s held is in %s beside it", err, b, aside)
		}
		return err
	}
	if err := placeIn(dir, aside, a); err != nil {
		return fmt.Errorf("the version is in place, and what %s held is in %s beside it: %w", b, aside, err)
	}
	return nil
}

// placeIn renames from to to in dir, where nothing may be: fs.ErrExist if something is now.
func placeIn(dir *os.File, from, to string) error {
	if err := unix.RenameatxNp(int(dir.Fd()), from, int(dir.Fd()), to, unix.RENAME_EXCL); err != nil {
		return &os.PathError{Op: "rename", Path: to, Err: err}
	}
	return nil
}

// removeIn removes the file called name in dir.
func removeIn(dir *os.File, name string) error {
	if err := unix.Unlinkat(int(dir.Fd()), name, 0); err != nil && !errors.Is(err, unix.ENOENT) {
		return &os.PathError{Op: "remove", Path: name, Err: err}
	}
	return nil
}

// locked reports whether the file has a flag that refuses every change: Finder's Locked, or
// append-only.
func locked(st *unix.Stat_t) bool {
	return st.Flags&(unix.UF_IMMUTABLE|unix.UF_APPEND|unix.SF_IMMUTABLE|unix.SF_APPEND) != 0
}

// sigOf is the stat of a file that changes when its contents may have.
func sigOf(fi fs.FileInfo) statSig {
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return statSig{size: fi.Size(), mtime: fi.ModTime().UnixNano()}
	}
	return statSig{dev: uint64(st.Dev), ino: st.Ino, size: st.Size, mtime: st.Mtimespec.Nano(), ctime: st.Ctimespec.Nano()}
}
