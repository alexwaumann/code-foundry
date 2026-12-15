// Package repolocktest is for tests of what takes turns (package repolock).
package repolocktest

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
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
// fails the test and says what is missing, and which processes the test still runs: a job that
// never has its turn would hang it, and so would a git command that never ends.
func Next[T any](t testing.TB, ch <-chan T, what string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(limit):
		t.Fatalf("no %s after %s; running processes:%s", what, limit, children())
		panic("unreachable")
	}
}

// children lists the processes this one started, and theirs indented below them: one line
// each, with its pid, its age and its command.
func children() string {
	ps := exec.Command("ps", "-axwwo", "pid=,ppid=,etime=,command=")
	out, err := ps.Output()
	if err != nil {
		return " " + err.Error()
	}
	of := map[string][][]string{} // parent's pid: pid, parent's pid, age, command
	for line := range strings.Lines(string(out)) {
		if f := strings.Fields(line); len(f) > 3 && f[0] != fmt.Sprint(ps.Process.Pid) {
			of[f[1]] = append(of[f[1]], f)
		}
	}
	var b strings.Builder
	var list func(pid, indent string)
	list = func(pid, indent string) {
		for _, f := range of[pid] {
			fmt.Fprintf(&b, "\n%s%s %s %s", indent, f[0], f[2], strings.Join(f[3:], " "))
			list(f[0], indent+"  ")
		}
	}
	list(fmt.Sprint(os.Getpid()), "  ")
	if b.Len() == 0 {
		return " none"
	}
	return b.String()
}
