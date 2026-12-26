package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The limit is for a check that hangs: the time it waits for its slot is not the check's.
func TestTimeLeftWithoutTheWait(t *testing.T) {
	const (
		waits = "make check: 1 of 1 slots taken, 7 waiting ahead of this one; this check waits its turn\n"
		got   = "make check: waited 1h18m57s for a slot\n"
		runs  = "make check: 1 of 1 slots taken; this check runs on 18 of 18 cores\n"
	)
	for name, tc := range map[string]struct {
		said      string
		ran, left time.Duration
	}{
		"no wait":                  {runs + "go vet ./...\n", 90 * time.Minute, 0},
		"it said nothing":          {"", 90 * time.Minute, 0},
		"it waits":                 {waits, 90 * time.Minute, 90 * time.Minute},
		"it still waits":           {waits, 5 * time.Hour, 90 * time.Minute},
		"it waited":                {waits + got + runs, 90 * time.Minute, 78*time.Minute + 57*time.Second},
		"it waited, and ran":       {waits + got + runs, 169 * time.Minute, -3 * time.Second},
		"a wait too short to tell": {waits + runs, 90 * time.Minute, 0},
	} {
		if left := timeLeft("sweep of 604328632\n\n"+tc.said, tc.ran, 90*time.Minute); left != tc.left {
			t.Errorf("%s: %s left, want %s", name, left, tc.left)
		}
	}
}

// timeLeft reads what cmd/checkslot prints, so it is held to what that prints now.
func TestTimeLeftReadsCheckslot(t *testing.T) {
	dir := t.TempDir()
	bin, lock := filepath.Join(dir, "checkslot"), filepath.Join(dir, "check.lock")
	if out, err := exec.Command("go", "build", "-o", bin, "../checkslot").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	held, err := os.Create(lock)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	if err := syscall.Flock(int(held.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	log, err := os.Create(filepath.Join(dir, "log"))
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	said := func() string {
		b, err := os.ReadFile(log.Name())
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	cmd := exec.CommandContext(t.Context(), bin, "-lock", lock, "--", "echo", "done")
	cmd.Stdout, cmd.Stderr = log, log
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	for !strings.HasSuffix(said(), "\n") {
		time.Sleep(time.Millisecond)
	}
	if left := timeLeft(said(), time.Hour, time.Minute); left != time.Minute {
		t.Errorf("while it waits %s are left, want all of the minute: %s", left, said())
	}
	time.Sleep(1100 * time.Millisecond) // it says how long it waited from one second on
	held.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if left := timeLeft(said(), time.Second, time.Minute); left < time.Minute || !strings.HasSuffix(said(), "done\n") {
		t.Errorf("once it ran %s are left, want the wait added to the 59s: %s", left, said())
	}
}
