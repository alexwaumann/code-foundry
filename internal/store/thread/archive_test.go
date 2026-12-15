package thread

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

func TestArchive(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		// setup returns the thread to archive.
		setup      func(e *env) Thread
		wantReason string // DisconnectReason after the archive
	}{
		{name: "a connected thread is closed", wantReason: ReasonClosed, setup: func(e *env) Thread {
			return e.connected(CreateOptions{Name: "live"})
		}},
		{name: "a pinned connected thread is closed and unpinned", wantReason: ReasonClosed, setup: func(e *env) Thread {
			s := e.connected(CreateOptions{Name: "pinned"})
			if _, err := e.m.Pin(e.ctx(), s.ID, true); err != nil {
				e.t.Fatal(err)
			}
			return s
		}},
		{name: "a disconnected thread is not closed again", wantReason: ReasonExited, setup: func(e *env) Thread {
			s := e.connected(CreateOptions{Name: "gone"})
			e.exit(s.ID, 0)
			return e.waitFor(s.ID, "exited", func(s Thread) bool { return s.State == StateDisconnected })
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			s := tt.setup(e)
			mine, err := e.terms.Create(e.ctx(), terminal.Spec{Argv: []string{"zsh"}, Cwd: e.wt, Labels: termlabel.Shell(s.ID, "r1", e.wt)})
			if err != nil {
				t.Fatal(err)
			}
			other, err := e.terms.Create(e.ctx(), terminal.Spec{Argv: []string{"zsh"}, Cwd: e.wt, Labels: termlabel.Shell("", "r1", e.wt)})
			if err != nil {
				t.Fatal(err)
			}

			before := time.Now()
			got, err := e.m.Archive(e.ctx(), s.ID, true)
			if err != nil {
				t.Fatal(err)
			}
			if got.State != StateDisconnected || got.DisconnectReason != tt.wantReason || got.Pinned {
				t.Errorf("archived = state %s reason %q pinned %v; want disconnected %q unpinned", got.State, got.DisconnectReason, got.Pinned, tt.wantReason)
			}
			if got.ArchivedAt.Before(before) || got.ArchivedAt.After(time.Now()) {
				t.Errorf("ArchivedAt = %v, want between %v and now", got.ArchivedAt, before)
			}
			if snap, _ := e.m.Snapshot().Thread(s.ID); !snap.ArchivedAt.Equal(got.ArchivedAt) {
				t.Errorf("snapshot ArchivedAt = %v, want %v", snap.ArchivedAt, got.ArchivedAt)
			}
			if _, err := e.terms.Get(e.ctx(), mine.ID); !errors.Is(err, terminal.ErrNotFound) {
				t.Errorf("the thread's shell after archive: %v, want gone", err)
			}
			if _, err := e.terms.Get(e.ctx(), other.ID); err != nil {
				t.Errorf("the worktree's shell after archive: %v, want kept", err)
			}

			// Archiving again keeps the first time.
			again, err := e.m.Archive(e.ctx(), s.ID, true)
			if err != nil || !again.ArchivedAt.Equal(got.ArchivedAt) {
				t.Errorf("archive again = %v, %v; want ArchivedAt kept at %v", again.ArchivedAt, err, got.ArchivedAt)
			}
		})
	}
}

// TestArchiveStatus: a turn (or a pending request) the archive cuts off reads idle
// "archived", not error "interrupted", and is never published as interrupted on the way
// (a board showed it under errors while the shells stopped); a thread interrupted before
// keeps its status.
func TestArchiveStatus(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		setup      statusSetup
		before     func(e *env, s Thread) // nil: archive the live thread
		want       Status
		wantReason string
	}{
		{name: "busy", setup: busySetup, want: StatusIdle, wantReason: ReasonArchived},
		{name: "at a permission prompt", setup: permissionSetup, want: StatusIdle, wantReason: ReasonArchived},
		{name: "idle", setup: idleSetup, want: StatusIdle, wantReason: "at prompt"},
		{name: "crashed before", setup: busySetup, want: StatusError, wantReason: ReasonCrashed,
			before: func(e *env, s Thread) {
				e.exit(s.ID, 1)
				e.waitFor(s.ID, "crashed", func(s Thread) bool { return s.State == StateDisconnected })
			}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e, s := tt.setup.start(t)
			if tt.before != nil {
				tt.before(e, s)
			}
			sub := bus.Subscribe[Event](e.bus, 1024)
			defer sub.Close()
			got, err := e.m.Archive(e.ctx(), s.ID, true)
			if err != nil {
				t.Fatal(err)
			}
			if got.Status != tt.want || got.StatusReason != tt.wantReason {
				t.Errorf("archived status %v %q, want %v %q", got.Status, got.StatusReason, tt.want, tt.wantReason)
			}
			for drained := false; !drained; {
				select {
				case ev := <-sub.C():
					if u, ok := ev.(Updated); ok && u.Thread.ID == s.ID && u.Thread.StatusReason == ReasonInterrupted {
						t.Errorf("published %v %q while archiving (archived at %v)", u.Thread.Status, u.Thread.StatusReason, u.Thread.ArchivedAt)
					}
				default:
					drained = true
				}
			}
			if n := sub.Dropped(); n > 0 {
				t.Errorf("%d events dropped", n)
			}
			rows, err := loadThreads(e.ctx(), e.m.opts.DB)
			if err != nil || len(rows) != 1 {
				t.Fatalf("load = %v, %v", rows, err)
			}
			if r := rows[0]; r.Status != tt.want || r.StatusReason != tt.wantReason {
				t.Errorf("persisted %v %q, want %v %q", r.Status, r.StatusReason, tt.want, tt.wantReason)
			}
		})
	}
}

// archived returns a disconnected, archived thread.
func (e *env) archived() Thread {
	e.t.Helper()
	s := e.connected(CreateOptions{Name: "archived"})
	got, err := e.m.Archive(e.ctx(), s.ID, true)
	if err != nil || got.ArchivedAt.IsZero() {
		e.t.Fatalf("Archive = %+v, %v", got, err)
	}
	return got
}

func TestUnarchive(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		// act unarchives thread id one way and returns the thread afterwards.
		act       func(e *env, id string) Thread
		wantState State
	}{
		{name: "archive false only clears it", wantState: StateDisconnected, act: func(e *env, id string) Thread {
			s, err := e.m.Archive(e.ctx(), id, false)
			if err != nil {
				e.t.Fatal(err)
			}
			return s
		}},
		{name: "reconnect", wantState: StateConnected, act: func(e *env, id string) Thread {
			if _, err := e.m.reconnect(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
			return e.waitFor(id, "connected", func(s Thread) bool { return s.State == StateConnected })
		}},
		{name: "pin", wantState: StateDisconnected, act: func(e *env, id string) Thread {
			s, err := e.m.Pin(e.ctx(), id, true)
			if err != nil || !s.Pinned {
				e.t.Fatalf("Pin = %+v, %v", s, err)
			}
			return s
		}},
		{name: "send", wantState: StateConnected, act: func(e *env, id string) Thread {
			// Archive only commits on a disconnected thread; a live archived one is
			// what a send would meet after a race, so mark it by hand.
			if _, err := e.m.reconnect(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
			e.waitFor(id, "connected", func(s Thread) bool { return s.State == StateConnected && s.Status != StatusUnknown })
			e.m.mu.Lock()
			e.m.recs[id].s.ArchivedAt = time.Now()
			e.m.mu.Unlock()
			if _, err := e.m.Send(e.ctx(), id, Message{Text: "again"}); err != nil {
				e.t.Fatal(err)
			}
			return e.waitFor(id, "unarchived", func(s Thread) bool { return s.ArchivedAt.IsZero() })
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			s := e.archived()
			got := tt.act(e, s.ID)
			if !got.ArchivedAt.IsZero() || got.State != tt.wantState {
				t.Errorf("after %s: ArchivedAt %v state %s; want unarchived, %s", tt.name, got.ArchivedAt, got.State, tt.wantState)
			}
			// Persisted: a restart still has it unarchived.
			e.restart()
			if got, err := e.m.Get(e.ctx(), s.ID); err != nil || !got.ArchivedAt.IsZero() {
				t.Errorf("after restart = %v, %v; want unarchived", got.ArchivedAt, err)
			}
		})
	}
}

func TestArchivedAtPersistsAcrossRestart(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.archived()
	e.restart()
	got, err := e.m.Get(e.ctx(), s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ArchivedAt.UnixMilli() != s.ArchivedAt.UnixMilli() || got.Pinned || got.State != StateDisconnected {
		t.Errorf("after restart = ArchivedAt %v pinned %v state %s; want %v, unpinned, disconnected",
			got.ArchivedAt, got.Pinned, got.State, s.ArchivedAt)
	}
}

// The cascade closes the hidden threads together: all four children are on their way out
// before any of them may exit, and still commit in tree order. One after the other, the
// second would never get there: the first is held, and nothing terminates it.
func TestArchiveCascadeClosesTogether(t *testing.T) {
	t.Parallel()
	gate := t.TempDir()
	e := newFixtureEnvAt(t, fixturePath("text-table"), []string{"CF_FAKE_CLAUDE_EXIT_GATE=" + gate},
		func(o *Options) { o.CloseTimeout = time.Hour })
	open := func() {
		if err := os.WriteFile(filepath.Join(gate, "open"), nil, 0o600); err != nil {
			t.Error(err)
		}
	}
	t.Cleanup(open)
	waiting := func(pid int) bool {
		_, err := os.Stat(filepath.Join(gate, strconv.Itoa(pid)))
		return err == nil
	}
	lead := e.connected(CreateOptions{Name: "lead"})
	leadPID := e.pid(lead.ID)
	var kids []Thread
	var pids []int
	for i := range 4 {
		k := e.connected(CreateOptions{Name: fmt.Sprintf("kid %d", i), CreatedBy: lead.ID})
		kids, pids = append(kids, k), append(pids, e.pid(k.ID))
	}
	done := make(chan error, 1)
	go func() {
		_, err := e.m.Archive(e.ctx(), lead.ID, true)
		done <- err
	}()
	for slices.ContainsFunc(pids, func(pid int) bool { return !waiting(pid) }) {
		select {
		case err := <-done:
			t.Fatalf("the archive ended (%v) before every child was closing", err)
		case <-time.After(5 * time.Millisecond):
		}
	}
	if waiting(leadPID) {
		t.Error("the lead closed before its children were archived")
	}
	open()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	prev := time.Time{}
	for _, k := range append(kids, lead) {
		s := e.snapshot(k.ID)
		if s.ArchivedAt.IsZero() || s.State != StateDisconnected {
			t.Fatalf("%s: archived %v, state %v", s.Name, s.ArchivedAt, s.State)
		}
		if s.ArchivedAt.Before(prev) {
			t.Errorf("%s archived before the thread above it in tree order", s.Name)
		}
		prev = s.ArchivedAt
	}
}
