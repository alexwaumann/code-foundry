package childproc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/alexwaumann/code-foundry/internal/procscan"
)

// How long StopLeft waits after SIGTERM before SIGKILL, and then for the end: well inside what
// a client gives a daemon it starts (client.ConnectOptions.StartTimeout, 10 s).
const (
	leftGrace    = 2 * time.Second
	leftKillWait = 2 * time.Second
)

// Ledger records on disk the long-lived processes a daemon starts, one small file each while
// it runs, so the next daemon of the same home can stop those of one that died: macOS ends no
// child with its parent, and a Claude finishes its turn without one. A record that cannot be
// written or read is logged and holds nothing up. A nil *Ledger records nothing.
type Ledger struct {
	dir string
	log *slog.Logger
}

// NewLedger returns the ledger kept in dir (paths.Children).
func NewLedger(dir string, log *slog.Logger) *Ledger { return &Ledger{dir: dir, log: log} }

// record is one file. The start time, in microseconds as the kernel keeps it, tells the
// process from a later one with its pid.
type record struct {
	PID     int            `json:"pid"`
	StartUS int64          `json:"start_us"`
	Reach   procscan.Reach `json:"reach"`
	Name    string         `json:"name"`
}

func (r record) file() string { return strconv.Itoa(r.PID) + "-" + strconv.FormatInt(r.StartUS, 10) }

// Track records the child pid, which leads its process group, and returns what drops the
// record. Call it before the child is waited for (its pid is its own until then) and drop
// after. reach "" is procscan.ReachGroup.
func (l *Ledger) Track(pid int, reach procscan.Reach, name string) (drop func()) {
	if l == nil {
		return func() {}
	}
	if reach == "" {
		reach = procscan.ReachGroup
	}
	path, err := l.write(pid, reach, name)
	if err != nil {
		l.log.Warn("a child process is not recorded: it would outlive a daemon that dies", "pid", pid, "name", name, "err", err)
		return func() {}
	}
	return func() { l.remove(path) }
}

func (l *Ledger) write(pid int, reach procscan.Reach, name string) (string, error) {
	p, err := procscan.Get(pid)
	if err != nil {
		return "", err
	}
	r := record{PID: pid, StartUS: p.Start.UnixMicro(), Reach: reach, Name: name}
	b, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	// Not the folders above it: a child started after the daemon's home was deleted does not
	// make the home again.
	if err := os.Mkdir(l.dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", err
	}
	path := filepath.Join(l.dir, r.file())
	return path, os.WriteFile(path, b, 0o600)
}

func (l *Ledger) remove(path string) {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		l.log.Warn("remove the record of a child process", "path", path, "err", err)
	}
}

// StopLeft stops what the ledger still names, which a daemon that died left running, and
// returns once it is gone, or after leftGrace and leftKillWait. Call it holding the home's
// lock, before anything is tracked. A daemon that stopped cleanly left no records, and then
// this only reads an empty directory.
func (l *Ledger) StopLeft(ctx context.Context) {
	files, err := os.ReadDir(l.dir)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			l.log.Warn("read the records of child processes", "err", err)
		}
		return
	}
	var roots []procscan.Root
	names := map[int]string{}
	for _, f := range files {
		r, err := readRecord(filepath.Join(l.dir, f.Name()))
		if err != nil {
			l.log.Warn("the record of a child process is not readable: what it names is not stopped", "file", f.Name(), "err", err)
			continue
		}
		roots = append(roots, procscan.Root{PID: r.PID, Start: time.UnixMicro(r.StartUS), Reach: r.Reach})
		names[r.PID] = r.Name
	}
	start := time.Now()
	var stopped, left []procscan.Proc
	if len(roots) > 0 {
		if stopped, left, err = procscan.StopOrphans(ctx, roots, leftGrace, leftKillWait); err != nil {
			l.log.Warn("stop what the last daemon left running", "err", err)
			return // the records stay for the next start
		}
	}
	list := func(ps []procscan.Proc) []string {
		out := make([]string, len(ps))
		for i, p := range ps {
			out[i] = strconv.Itoa(p.PID)
			if n := names[p.PID]; n != "" {
				out[i] = fmt.Sprintf("%s (%d)", n, p.PID)
			}
		}
		return out
	}
	if len(stopped) > 0 {
		l.log.Info("stopped what a daemon that died left running", "processes", list(stopped),
			"took", time.Since(start).Round(time.Millisecond).String())
	}
	if len(left) > 0 {
		l.log.Warn("still running after SIGKILL", "processes", list(left))
	}
	running := map[string]bool{}
	for _, p := range left {
		running[record{PID: p.PID, StartUS: p.Start.UnixMicro()}.file()] = true
	}
	for _, f := range files {
		if !running[f.Name()] {
			l.remove(filepath.Join(l.dir, f.Name()))
		}
	}
}

func readRecord(path string) (record, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return record{}, err
	}
	var r record
	if err := json.Unmarshal(b, &r); err != nil {
		return record{}, err
	}
	if r.PID <= 1 || r.StartUS <= 0 {
		return record{}, fmt.Errorf("names no process: %s", b)
	}
	return r, nil
}
