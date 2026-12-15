// Package repolocktest is for tests of what takes turns (package repolock).
package repolocktest

import (
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// Wait is a job that has to wait: the directory it is in, and the part it waits for.
type Wait struct {
	Dir  string
	Part repolock.Part
}

// New returns Locks, and the jobs that have to wait as they start to.
func New() (*repolock.Locks, <-chan Wait) {
	l, waits := repolock.New(), make(chan Wait, 16)
	l.OnWait = func(dir string, p repolock.Part) { waits <- Wait{dir, p} }
	return l, waits
}

// limit is how long Next waits. What it waits for takes a few git commands.
const limit = 20 * time.Second

// Next returns what comes on ch, or the zero value once ch is closed. When nothing does it
// fails the test and says what is missing: a job that never has its turn would hang it.
func Next[T any](t testing.TB, ch <-chan T, what string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(limit):
		t.Fatalf("no %s after %s", what, limit)
		panic("unreachable")
	}
}
