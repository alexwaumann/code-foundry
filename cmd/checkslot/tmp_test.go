package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
)

// deadPid is the pid of a process that has ended.
func deadPid(t *testing.T) int {
	t.Helper()
	cmd := exec.Command("true")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	return cmd.Process.Pid
}

func mkdir(t *testing.T, dir string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "left"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	return dir
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// The sweep removes a folder of a pid that no process has and whose lock nobody holds, and
// nothing else: not a live pid's (whoever's), not a held one, not another name, and not
// through a link named like a pid.
func TestSweepRemovesOnlyTheGone(t *testing.T) {
	d := tmpDirs{root: t.TempDir()}
	dead := deadPid(t)
	gone := mkdir(t, filepath.Join(d.root, strconv.Itoa(dead)))
	live := mkdir(t, filepath.Join(d.root, strconv.Itoa(os.Getppid())))
	other := mkdir(t, filepath.Join(d.root, "notes"))
	padded := mkdir(t, filepath.Join(d.root, "0"+strconv.Itoa(dead)))

	heldDir := mkdir(t, filepath.Join(d.root, strconv.Itoa(deadPid(t))))
	f, err := os.OpenFile(filepath.Join(heldDir, heldName), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}

	target := mkdir(t, filepath.Join(t.TempDir(), "elsewhere"))
	link := filepath.Join(d.root, strconv.Itoa(deadPid(t)))
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}

	d.sweep()

	if exists(gone) {
		t.Error("the folder of a pid that is gone was kept")
	}
	for name, p := range map[string]string{"a live pid's": live, "a held one": heldDir, "another name": other, "a padded pid": padded, "a link": link} {
		if !exists(p) {
			t.Errorf("%s folder was removed", name)
		}
	}
	if !exists(filepath.Join(target, "left")) {
		t.Error("the sweep removed what a link points to")
	}
}

// make gives the command its slot's folder with its lock held, the same path run after run
// (go test's cache keys on TMPDIR), emptied of what a stopped run left; remove takes it away.
func TestMakeAndRemove(t *testing.T) {
	d := tmpDirs{root: filepath.Join(t.TempDir(), "check")}
	want := filepath.Join(d.root, "slot-1")
	stopped := mkdir(t, filepath.Join(want, "TestStopped1", "001"))
	for run := range 2 {
		dir, lock, err := d.make(1)
		if err != nil {
			t.Fatal(err)
		}
		if dir != want {
			t.Fatalf("run %d: folder %s, want %s", run, dir, want)
		}
		if !held(filepath.Join(dir, heldName), false) {
			t.Fatal("the folder's lock is not held")
		}
		if exists(stopped) {
			t.Fatal("what a stopped run left was kept")
		}
		mkdir(t, filepath.Join(dir, "TestLeft123", "001"))
		d.remove(dir, lock)
		if exists(dir) {
			t.Fatalf("run %d: the folder was kept after the command ended", run)
		}
	}
}

// A slot's folder that is held, by a check of another lock file or one that outlived its
// checkslot, is left to it: this run takes a folder of its pid, emptied of nothing of the
// other's.
func TestAHeldSlotGivesAPidFolder(t *testing.T) {
	d := tmpDirs{root: t.TempDir()}
	other, otherLock, err := d.make(1)
	if err != nil {
		t.Fatal(err)
	}
	defer otherLock.Close()
	theirs := mkdir(t, filepath.Join(other, "TestRunning1"))
	dir, lock, err := d.make(1)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(d.root, strconv.Itoa(os.Getpid())); dir != want {
		t.Fatalf("folder %s, want %s", dir, want)
	}
	if !exists(theirs) {
		t.Fatal("the other check's files were removed")
	}
	d.remove(dir, lock)
}

// A folder whose lock something the command started still holds stays: a later sweep
// removes it once that has ended.
func TestRemoveKeepsAHeldFolder(t *testing.T) {
	d := tmpDirs{root: t.TempDir()}
	dir, lock, err := d.make(1)
	if err != nil {
		t.Fatal(err)
	}
	// What the command started holds the lock through its copy of the descriptor.
	child, err := syscall.Dup(int(lock.Fd()))
	if err != nil {
		t.Fatal(err)
	}
	d.remove(dir, lock)
	if !exists(dir) {
		t.Fatal("a folder still held was removed")
	}
	_ = syscall.Close(child)
	d.remove(dir, lock)
	if exists(dir) {
		t.Fatal("the folder was kept once nothing held it")
	}
}

// A root that is a link, or not a folder, is refused rather than swept.
func TestRootMustBeAFolderOfOurOwn(t *testing.T) {
	target := t.TempDir()
	link := filepath.Join(t.TempDir(), "check")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if _, _, err := (tmpDirs{root: link}).make(1); err == nil {
		t.Fatal("a root that is a link was taken")
	}
	file := filepath.Join(t.TempDir(), "check")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := (tmpDirs{root: file}).make(1); err == nil {
		t.Fatal("a root that is a file was taken")
	}
}
