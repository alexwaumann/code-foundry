package db

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// The database holds every thread's words: a new one and one that an older version left
// readable by others are the user's alone once opened, and so is what SQLite keeps beside it.
func TestOpenKeepsTheDatabaseToTheUser(t *testing.T) {
	for _, tc := range []struct {
		name   string
		before func(t *testing.T, path string)
	}{
		{"new", func(*testing.T, string) {}},
		{"left open to others", func(t *testing.T, path string) {
			db, err := Open(context.Background(), path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(`CREATE TABLE kept (x)`); err != nil {
				t.Fatal(err)
			}
			// Open, so its log and shared memory stay on disk, as a crash leaves them.
			for _, s := range sidecars {
				if err := os.Chmod(path+s, 0o644); err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
			}
			t.Cleanup(func() { _ = db.Close() })
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "db.sqlite")
			tc.before(t, path)
			db, err := Open(context.Background(), path)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = db.Close() }()
			if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS written (x)`); err != nil {
				t.Fatal(err)
			}
			for _, s := range []string{"", "-wal", "-shm"} {
				fi, err := os.Stat(path + s)
				if err != nil {
					t.Fatal(err)
				}
				if m := fi.Mode().Perm(); m != 0o600 {
					t.Errorf("%s is %v, want -rw-------", filepath.Base(path+s), m)
				}
			}
		})
	}
}

// SQLite's shared lock on the database stays with the daemon for as long as its pool is open:
// it is how another process that opens and closes the database knows that it is not the last
// one, which would checkpoint and remove the log under the daemon. Closing any descriptor of a
// file drops every lock that the process holds on it, so Open opens no file that is there.
// Another process asks (F_GETLK says nothing of the asker's own locks).
func TestOpenKeepsSQLitesLock(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "db.sqlite")
	held := func(when string) {
		t.Helper()
		cmd := exec.Command(os.Args[0], "-test.run=^TestHelperSharedLock$", "-test.count=1")
		cmd.Env = append(os.Environ(), "CF_DB_LOCK_PATH="+path)
		out, err := cmd.CombinedOutput()
		switch {
		case err != nil:
			t.Fatalf("%s: ask for the lock: %v\n%s", when, err, out)
		case !strings.Contains(string(out), "lock: held"):
			t.Errorf("%s: the daemon does not hold SQLite's shared lock on the database:\n%s", when, out)
		}
	}
	d, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	held("new")
	_ = d.Close()

	d, err = Open(ctx, path) // a home that has its database
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	held("opened again")
	if _, err := d.ExecContext(ctx, `CREATE TABLE written (x)`); err != nil {
		t.Fatal(err)
	}
	held("after a write")
	var conns []io.Closer
	for range 4 { // as many at once as the daemon has
		c, err := d.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.PingContext(ctx); err != nil {
			t.Fatal(err)
		}
		conns = append(conns, c)
	}
	held("with four connections")
	for _, c := range conns {
		_ = c.Close()
	}
	other, err := Open(ctx, path) // another pool of the process: a test's, an upgrade step's
	if err != nil {
		t.Fatal(err)
	}
	_ = other.Close()
	held("after another pool came and went")
}

// TestHelperSharedLock is TestOpenKeepsSQLitesLock's other process: it says whether a process
// holds a lock on SQLite's shared bytes of the database at $CF_DB_LOCK_PATH.
func TestHelperSharedLock(t *testing.T) {
	path := os.Getenv("CF_DB_LOCK_PATH")
	if path == "" {
		t.Skip("the other process of TestOpenKeepsSQLitesLock")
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
