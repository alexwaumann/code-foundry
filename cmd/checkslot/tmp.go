package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
)

// The command's temp folder. A go test binary that is killed, or that ends by its -timeout
// panic, runs no t.Cleanup, and a go command that is killed leaves its work folder: checks
// stopped partway left hundreds of folders and some 100,000 files in the user's $TMPDIR. So
// the command gets a folder of its own as TMPDIR and GOTMPDIR, emptied when it is taken and
// removed when the command ends, however it ends.
//
// Its name stays the same from check to check, <root>/slot-<n> for the slot held: go test
// keeps a package's result only while the environment variables its tests read are the same,
// and os.TempDir (so t.TempDir) reads TMPDIR. A name of its own each time would run every
// package in every check. The slot's flock keeps other checks of the same lock out, and the
// folder's own lock (heldName), which the command and what it starts inherit, keeps out a
// check of another lock file, and one whose checkslot ended before the command did. A check
// that finds the slot's folder held takes <root>/<its pid> for that run, uncached.
//
// A pid folder whose checkslot was killed outright is removed by a later check: it is kept
// while its pid lives, whoever has that pid now, and while its lock is held.
//
// The root, tmpRoot, is in the user's own $TMPDIR, so a test sees the same ancestors as it
// always has: fsx.TempRoots drops /tmp when the test's home, in its temp folder, lies under it,
// and a temp folder inside the home would drop the temp folder itself. $TMPDIR is the user's
// alone (0700), so no one else can have put a link where the root goes. On macOS the folder is
// some 64 bytes; the one test socket made in a temp folder (peer_test) is then 83, within
// sun_path's 104, and the tests that make a daemon's socket put its home under /tmp themselves.
func tmpRoot() string { return filepath.Join(os.TempDir(), "cf-check") }

// heldName is the file in a command's folder whose lock its check holds.
const heldName = ".held"

type tmpDirs struct{ root string }

// make sweeps the pid folders of checks that are gone, and takes the folder of slot (from 1),
// or this process's pid folder when that one is held: the folder and the open file whose
// lock it holds, for the command to inherit.
func (d tmpDirs) make(slot int) (string, *os.File, error) {
	if err := d.ensureRoot(); err != nil {
		return "", nil, err
	}
	d.sweep()
	if dir, f, ok := d.take(filepath.Join(d.root, "slot-"+strconv.Itoa(slot))); ok {
		return dir, f, nil
	}
	dir, f, ok := d.take(filepath.Join(d.root, strconv.Itoa(os.Getpid())))
	if !ok {
		return "", nil, fmt.Errorf("no temp folder for the check in %s: the slot's and this pid's are held, or are not folders", d.root)
	}
	return dir, f, nil
}

// take makes dir, locks its heldName and empties the rest. It reports false when dir is
// held by another check or is no folder (a link, a file).
func (d tmpDirs) take(dir string) (string, *os.File, bool) {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", nil, false
	}
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
		return "", nil, false
	}
	f, err := os.OpenFile(filepath.Join(dir, heldName), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return "", nil, false
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		return "", nil, false
	}
	// What a run that was stopped left. RemoveAll removes a link, not what it points to.
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if e.Name() != heldName {
			_ = os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
	return dir, f, true
}

// remove lets go of the lock and removes dir, unless something the command started still
// holds it: then the next check of the slot empties it, or a later sweep removes a pid's.
func (d tmpDirs) remove(dir string, lock *os.File) {
	_ = lock.Close()
	if !held(filepath.Join(dir, heldName), false) {
		_ = os.RemoveAll(dir)
	}
}

// ensureRoot makes the root, and refuses one that is not a folder of this user's own: under
// a shared temp folder anyone may have made it first, as a link to where they would have us
// remove files.
func (d tmpDirs) ensureRoot() error {
	if err := os.Mkdir(d.root, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	fi, err := os.Lstat(d.root)
	if err != nil {
		return err
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !fi.IsDir() || !ok || int(st.Uid) != os.Getuid() {
		return fmt.Errorf("%s is not a folder of this user's own: checks keep their temp folders there, so remove it", d.root)
	}
	return nil
}

// sweep removes the pid folders of checks that are gone: the root's direct children named by
// a pid that no process has, whose lock nobody holds. It goes through no symlink: one named
// like a pid is left alone, and RemoveAll removes a link inside a folder, not what it points to.
func (d tmpDirs) sweep() {
	entries, err := os.ReadDir(d.root)
	if err != nil {
		return
	}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 0 || strconv.Itoa(pid) != e.Name() {
			continue
		}
		dir := filepath.Join(d.root, e.Name())
		if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
			continue
		}
		if alive(pid) || held(filepath.Join(dir, heldName), false) {
			continue
		}
		_ = os.RemoveAll(dir)
	}
}

// alive reports whether a process has pid, whoever's it is.
func alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}
