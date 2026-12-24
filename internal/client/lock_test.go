package client

import (
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

// Only a free lock says that no daemon runs; a held one is a daemon, with the pid it recorded.
func TestLockHolder(t *testing.T) {
	p := paths.New(t.TempDir())
	if pid, held, err := LockHolder(p); err != nil || held || pid != 0 {
		t.Fatalf("no lock file: pid %d, held %t, err %v", pid, held, err)
	}
	writeFile(t, p.Lock(), "4242\n")
	if pid, held, err := LockHolder(p); err != nil || held || pid != 0 {
		t.Fatalf("a free lock: pid %d, held %t, err %v", pid, held, err)
	}

	// flock(2) locks belong to an open file, so a second open in this process is refused as
	// another process would be.
	f, err := os.OpenFile(p.Lock(), os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if pid, held, err := LockHolder(p); err != nil || !held || pid != 4242 {
		t.Fatalf("a held lock: pid %d, held %t, err %v", pid, held, err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	if _, held, _ := LockHolder(p); held {
		t.Error("held once let go")
	}

	if got := (&HungError{PID: 4242, Lock: p.Lock()}).Error(); !strings.Contains(got, "pid 4242") || !strings.Contains(got, "does not answer") {
		t.Errorf("HungError = %q", got)
	}
}
