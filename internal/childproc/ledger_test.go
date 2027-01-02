package childproc

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/procscan"
)

func files(t *testing.T, dir string) []string {
	t.Helper()
	es, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range es {
		names = append(names, e.Name())
	}
	return names
}

// A child is on record from its start until it exits.
func TestLedgerFollowsAChild(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "children")
	l := NewLedger(dir, slog.New(slog.DiscardHandler))
	p, err := Start(Spec{Argv: []string{"/bin/cat"}, Name: "cat", Ledger: l, Reach: procscan.ReachTree})
	if err != nil {
		t.Fatal(err)
	}
	proc, err := procscan.Get(p.Pid())
	if err != nil {
		t.Fatal(err)
	}
	names := files(t, dir)
	if len(names) != 1 {
		t.Fatalf("records %v, want one", names)
	}
	got, err := readRecord(filepath.Join(dir, names[0]))
	if want := (record{PID: p.Pid(), StartUS: proc.Start.UnixMicro(), Reach: procscan.ReachTree, Name: "cat"}); err != nil || got != want {
		t.Errorf("record %+v, %v; want %+v", got, err, want)
	}
	_ = p.Stdin().Close()
	<-p.Done()
	if names := files(t, dir); len(names) != 0 {
		t.Errorf("records after the exit: %v", names)
	}
}

// What cannot be recorded starts all the same, and is logged.
func TestLedgerNeverHoldsAChildUp(t *testing.T) {
	file := filepath.Join(t.TempDir(), "children")
	if err := os.WriteFile(file, nil, 0o600); err != nil { // no directory can be made there
		t.Fatal(err)
	}
	var log bytes.Buffer
	l := NewLedger(file, slog.New(slog.NewTextHandler(&log, nil)))
	l.StopLeft(context.Background())
	p, err := Start(Spec{Argv: []string{"/bin/echo", "ran"}, Ledger: l})
	if err != nil {
		t.Fatal(err)
	}
	out, _ := io.ReadAll(p.Stdout())
	<-p.Done()
	if string(out) != "ran\n" || !strings.Contains(log.String(), "a child process is not recorded") {
		t.Errorf("out %q, log %s", out, log.String())
	}
}

// A child started after the daemon's home was deleted is not recorded, and the home is not made
// again for it.
func TestLedgerMakesNoHomeAgain(t *testing.T) {
	home := filepath.Join(t.TempDir(), "home")
	var log bytes.Buffer
	l := NewLedger(filepath.Join(home, "children"), slog.New(slog.NewTextHandler(&log, nil)))
	p, err := Start(Spec{Argv: []string{"/bin/echo", "ran"}, Ledger: l})
	if err != nil {
		t.Fatal(err)
	}
	<-p.Done()
	if _, err := os.Stat(home); !os.IsNotExist(err) {
		t.Errorf("the home is there again: %v", err)
	}
	if !strings.Contains(log.String(), "a child process is not recorded") {
		t.Errorf("log %s", log.String())
	}
}

// StopLeft stops only what a record names exactly and drops every record it is done with.
func TestStopLeft(t *testing.T) {
	dir := t.TempDir()
	var log bytes.Buffer
	l := NewLedger(dir, slog.New(slog.NewTextHandler(&log, nil)))
	l.StopLeft(context.Background()) // a clean start says nothing
	if log.Len() != 0 {
		t.Errorf("logged at a clean start: %s", log.String())
	}

	// This test's own child: its parent runs, as another daemon's would (a copied home).
	mine := exec.Command("/bin/sleep", "1000")
	mine.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := mine.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = mine.Process.Kill(); _ = mine.Wait() })
	l.Track(mine.Process.Pid, "", "mine")

	out, err := exec.Command("/bin/sh", "-c", `set -m; sleep 1000 >/dev/null 2>&1 & echo $!`).Output()
	if err != nil {
		t.Fatal(err)
	}
	orphan, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = syscall.Kill(orphan, syscall.SIGKILL) })
	l.Track(orphan, "", "orphan")
	for name, body := range map[string]string{"cut": `{"pid":`, "empty": "", "zero": "{}"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	l.StopLeft(context.Background())
	if p, err := procscan.Get(orphan); err == nil && !p.Zombie {
		t.Errorf("the orphan still runs: %+v", p)
	}
	if p, err := procscan.Get(mine.Process.Pid); err != nil || p.Zombie {
		t.Errorf("a child whose parent runs was stopped: %+v, %v", p, err)
	}
	if names := files(t, dir); len(names) != 0 {
		t.Errorf("records left: %v", names)
	}
	if n := strings.Count(log.String(), "is not readable"); n != 3 {
		t.Errorf("%d unreadable records logged, want 3:\n%s", n, log.String())
	}
	if !strings.Contains(log.String(), "orphan ("+strconv.Itoa(orphan)+")") {
		t.Errorf("the log does not name the orphan:\n%s", log.String())
	}
}
