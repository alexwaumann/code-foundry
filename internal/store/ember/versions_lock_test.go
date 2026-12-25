package ember

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// A saved version is read while another pool has the archive open in SQLite, as when a task's
// version is written meanwhile: the reader opens no descriptor of the archive, since closing one
// drops every lock that the process holds on it, SQLite's too. Another process asks (F_GETLK
// says nothing of the asker's own locks).
func TestArchiveKeepsSQLitesLock(t *testing.T) {
	ctx := t.Context()
	e := newEnv(t)
	path := filepath.Join(e.dir, versionsFile)
	held := func(when string) {
		t.Helper()
		cmd := exec.Command(os.Args[0], "-test.run=^TestHelperArchiveLock$", "-test.count=1")
		cmd.Env = append(os.Environ(), "CF_ARCHIVE_LOCK_PATH="+path)
		out, err := cmd.CombinedOutput()
		switch {
		case err != nil:
			t.Fatalf("%s: ask for the lock: %v\n%s", when, err, out)
		case !strings.Contains(string(out), "lock: held"):
			t.Errorf("%s: SQLite's shared lock on the archive is gone:\n%s", when, out)
		}
	}
	db, err := e.s.archive(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	var n int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM versions").Scan(&n); err != nil {
		t.Fatal(err)
	}
	held("in a read")
	for _, create := range []bool{false, true} { // a saved version read, and one written
		other, err := e.s.archive(ctx, create)
		if err != nil {
			t.Fatal(err)
		}
		_ = other.Close()
		held(fmt.Sprintf("after another pool (create %v) came and went", create))
	}
}

// TestHelperArchiveLock is TestArchiveKeepsSQLitesLock's other process: it says whether a
// process holds a lock on SQLite's shared bytes of the archive at $CF_ARCHIVE_LOCK_PATH.
func TestHelperArchiveLock(t *testing.T) {
	path := os.Getenv("CF_ARCHIVE_LOCK_PATH")
	if path == "" {
		t.Skip("the other process of TestArchiveKeepsSQLitesLock")
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	// os_unix.c: a shared lock is a read lock on SHARED_SIZE bytes from SHARED_FIRST.
	const pendingByte = 0x40000000
	lk := unix.Flock_t{Type: unix.F_WRLCK, Whence: io.SeekStart, Start: pendingByte + 2, Len: 510}
	if err := unix.FcntlFlock(f.Fd(), unix.F_GETLK, &lk); err != nil {
		t.Fatal(err)
	}
	if lk.Type == unix.F_UNLCK {
		fmt.Println("lock: free")
	} else {
		fmt.Printf("lock: held by pid %d\n", lk.Pid)
	}
}
