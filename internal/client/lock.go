package client

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"syscall"

	"github.com/alexwaumann/code-foundry/internal/paths"
)

// HungError is a daemon that holds daemon.lock and does not answer: stopped (SIGSTOP), or on a
// machine too busy for it to answer in time. That no daemon answers does not say that none runs.
type HungError struct {
	// PID is the pid daemon.lock records, 0 when it is unreadable.
	PID  int
	Lock string
}

func (e *HungError) Error() string {
	if e.PID == 0 {
		return fmt.Sprintf("a process holds %s but no daemon answers: it is still shutting down, or hung", e.Lock)
	}
	return fmt.Sprintf("a daemon (pid %d) holds %s but does not answer: it is still shutting down, or hung (`kill %d` ends it)", e.PID, e.Lock, e.PID)
}

// LockHolder reports whether a process holds daemon.lock of p, a daemon that answers or not,
// and the pid the file records. Only a lock that is free says for certain that no daemon runs.
// It takes a free lock for a moment: a daemon that starts in that moment waits for it when a
// client started it (FlagWaitLock), and says that another one runs when started by hand.
func LockHolder(p paths.Paths) (pid int, held bool, err error) {
	f, err := os.OpenFile(p.Lock(), os.O_RDWR, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, false, nil // no daemon ever ran in this home
	}
	if err != nil {
		return 0, false, fmt.Errorf("open %s: %w", p.Lock(), err)
	}
	defer func() { _ = f.Close() }()
	switch err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); {
	case err == nil:
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		return 0, false, nil
	case errors.Is(err, syscall.EWOULDBLOCK):
		return lockPID(p.Lock()), true, nil
	default:
		return 0, false, fmt.Errorf("flock %s: %w", p.Lock(), err)
	}
}
