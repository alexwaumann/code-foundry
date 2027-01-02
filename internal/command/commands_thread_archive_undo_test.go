package command_test

import (
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// clock is a test's time, which it moves on.
type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// archiveUndoEnv is threadUndoEnv with one clock for the undos and the threads, and a start
// of the daemon again on the same database (restart).
type archiveUndoEnv struct {
	*threadUndoEnv
	clock *clock
}

func newArchiveUndoEnv(t *testing.T) *archiveUndoEnv {
	t.Helper()
	e := &archiveUndoEnv{threadUndoEnv: &threadUndoEnv{}, clock: &clock{now: time.Date(2027, 1, 2, 15, 17, 0, 0, time.UTC)}}
	d := dbtest.Open(t)
	b := bus.New()
	e.thread, e.layout = threadtest.New(b), layouttest.New(b)
	e.thread.DB, e.layout.DB, e.thread.Now = d, d, e.clock.Now
	e.thread.Put(thread.Thread{ID: loginID, Name: "Login", ProjectID: "web", State: thread.StateDisconnected, Pinned: true})
	e.thread.Put(thread.Thread{ID: secondID, Name: "Other", ProjectID: "web", State: thread.StateDisconnected})
	e.layout.Put(seeded())
	e.start(t, b)
	return e
}

// start registers the verbs over a new undo store on the threads' database, as the daemon
// does at each start, and settles what the last one left.
func (e *archiveUndoEnv) start(t *testing.T, b *bus.Bus) {
	t.Helper()
	e.reg, e.undos = newRegistry(), undo.New(undo.Options{DB: e.thread.DB, Now: e.clock.Now})
	tb := api.NewThread(e.thread, b)
	if err := errors.Join(
		command.RegisterUndo(e.reg, e.undos, plugin.CommandErrorCode),
		command.RegisterThread(e.reg, tb),
		command.RegisterThreadLifecycle(e.reg, tb, &commandtest.Emitter{}),
		command.RegisterLayout(e.reg, command.LayoutDeps{Layout: e.layout, Thread: tb}),
	); err != nil {
		t.Fatal(err)
	}
	e.undos.SetRules(e.reg.UndoRules())
	e.undos.Settle(t.Context())
}

func (e *archiveUndoEnv) finished() []string {
	var out []string
	for _, c := range e.thread.Calls() {
		if strings.HasPrefix(c, "FinishArchived ") {
			out = append(out, strings.TrimPrefix(c, "FinishArchived "))
		}
	}
	return out
}

func (e *archiveUndoEnv) archived(t *testing.T, id string) bool {
	t.Helper()
	s, err := e.thread.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return !s.ArchivedAt.IsZero()
}

// The window's archive is one compensating undo, named as its toast says, that brings the
// threads back with their pins; a call on several puts back each.
func TestArchiveUndo(t *testing.T) {
	tests := []struct {
		name  string
		args  map[string]string
		label string
		ids   []string
	}{
		{"one", map[string]string{"thread": loginID}, "Archived “Login”", []string{loginID}},
		{"several", map[string]string{"thread": loginID + "," + secondID}, "Archived 2 threads", []string{loginID, secondID}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newArchiveUndoEnv(t)
			res := e.run(t, "thread.archive", tt.args)
			if res.Undo == nil || res.Undo.Label != tt.label || res.Undo.Class != pageapi.UndoCompensating || res.Undo.Loses != "" {
				t.Fatalf("undo %+v, want %q", res.Undo, tt.label)
			}
			ran := e.undo(t, res.Undo)
			if len(ran.Refused) != 0 || !slices.Equal(ran.Done, tt.ids) {
				t.Fatalf("ran %+v", ran)
			}
			for _, id := range tt.ids {
				if e.archived(t, id) {
					t.Errorf("%s still archived", id)
				}
			}
			if s, _ := e.thread.Get(t.Context(), loginID); !s.Pinned {
				t.Error("Login's pin did not come back")
			}
			if got := e.finished(); len(got) != 0 {
				t.Errorf("finished %q, though the archive was undone", got)
			}
		})
	}
}

// Archiving a thread Claude works in asks nothing in the window, whose toast says that Claude
// was stopped; the terminal, which shows no toast, still asks.
func TestArchiveUndoOfAStoppedTurn(t *testing.T) {
	e := newArchiveUndoEnv(t)
	e.thread.Put(thread.Thread{ID: loginID, Name: "Login", ProjectID: "web", State: thread.StateConnected, Status: thread.StatusBusy})
	args := map[string]string{"thread": loginID}
	var ce *command.ConfirmError
	if _, err := e.reg.Invoke(t.Context(), cli, "thread.archive", args); !errors.As(err, &ce) {
		t.Fatalf("the terminal's archive: %v, want its question", err)
	}
	res := e.run(t, "thread.archive", args)
	if res.Undo == nil || res.Undo.Label != "Archived “Login”" || res.Undo.Loses != "Claude was stopped" {
		t.Fatalf("undo %+v, want one that says Claude was stopped", res.Undo)
	}
}

// A thread archived again, or removed, since stays as it is: its part is refused with what
// happened, and the rest comes back.
func TestArchiveUndoMovedOn(t *testing.T) {
	e := newArchiveUndoEnv(t)
	res := e.run(t, "thread.archive", map[string]string{"thread": loginID + "," + secondID})
	e.run(t, "thread.archive", map[string]string{"thread": loginID, "archived": "false"})
	e.clock.add(time.Second)
	e.run(t, "thread.archive", map[string]string{"thread": loginID})
	ran := e.undo(t, res.Undo)
	if !slices.Equal(ran.Done, []string{secondID}) || len(ran.Refused) != 1 || ran.Refused[0].Part != loginID ||
		ran.Refused[0].Code != pageapi.Changed || ran.Refused[0].Error != "it was archived again since" {
		t.Fatalf("ran %+v, want Login refused as archived again", ran)
	}
	if !e.archived(t, loginID) || e.archived(t, secondID) {
		t.Error("the refused part changed, or the other did not come back")
	}
}

// An undo that runs out finishes each archive that still stands as it left it: its worktree
// cleanup runs then, and only then. One unarchived since is left alone.
func TestArchiveUndoRunsOut(t *testing.T) {
	e := newArchiveUndoEnv(t)
	e.run(t, "thread.archive", map[string]string{"thread": loginID + "," + secondID})
	e.run(t, "thread.archive", map[string]string{"thread": secondID, "archived": "false"})
	e.clock.add(undo.For - time.Second)
	e.undos.Sweep(t.Context())
	if got := e.finished(); len(got) != 0 {
		t.Fatalf("finished %q before the undo ran out", got)
	}
	e.clock.add(2 * time.Second)
	e.undos.Sweep(t.Context())
	if got := e.finished(); !slices.Equal(got, []string{loginID}) {
		t.Fatalf("finished %q, want Login alone", got)
	}
	e.undos.Sweep(t.Context())
	if got := e.finished(); len(got) != 1 {
		t.Errorf("finished %q: the next sweep finished again", got)
	}
}

// A daemon started again within the ten minutes still holds the archive, and its sweep
// finishes it once the undo runs out. A crash between the end and Finish leaves an expired
// undo with its parts: the next start finishes it.
func TestArchiveUndoAcrossAStart(t *testing.T) {
	t.Run("held, then run out", func(t *testing.T) {
		e := newArchiveUndoEnv(t)
		e.run(t, "thread.archive", map[string]string{"thread": loginID})
		e.clock.add(time.Minute)
		e.start(t, bus.New())
		if list, _ := e.undos.Holding(t.Context()); len(list) != 1 || len(e.finished()) != 0 {
			t.Fatalf("after a start: holding %+v, finished %q", list, e.finished())
		}
		e.clock.add(undo.For)
		e.undos.Sweep(t.Context())
		if got := e.finished(); !slices.Equal(got, []string{loginID}) {
			t.Errorf("finished %q, want Login", got)
		}
	})
	t.Run("a crash before Finish", func(t *testing.T) {
		e := newArchiveUndoEnv(t)
		res := e.run(t, "thread.archive", map[string]string{"thread": loginID})
		if _, err := e.thread.DB.ExecContext(t.Context(), `UPDATE undos SET state = 'expired', ended_at = ? WHERE id = ?`, e.clock.Now().UnixMilli(), res.Undo.UndoID); err != nil {
			t.Fatal(err)
		}
		e.start(t, bus.New())
		if got := e.finished(); !slices.Equal(got, []string{loginID}) {
			t.Errorf("finished %q, want Login", got)
		}
		e.start(t, bus.New())
		if got := e.finished(); len(got) != 1 {
			t.Errorf("finished %q: a second start finished again", got)
		}
	})
}

// Removing a space with its threads keeps its question; its undo brings back the threads and
// says that the space stays removed.
func TestSpaceRemoveArchiveUndo(t *testing.T) {
	e := newArchiveUndoEnv(t)
	args := map[string]string{"space": "Main", "archive": "true"}
	var ce *command.ConfirmError
	if _, err := e.reg.Invoke(t.Context(), window, "space.remove", args); !errors.As(err, &ce) {
		t.Fatalf("space.remove --archive from the window: %v, want its question", err)
	}
	res, err := e.reg.Invoke(t.Context(), window, "space.remove", args, command.Confirmed(true))
	if err != nil {
		t.Fatal(err)
	}
	if res.Undo == nil || res.Undo.Label != "Removed the space “Main” and archived 2 threads" || res.Undo.Class != pageapi.UndoCompensating ||
		res.Undo.Loses != "The space and its tabs stay removed" {
		t.Fatalf("undo %+v", res.Undo)
	}
	if ran := e.undo(t, res.Undo); len(ran.Refused) != 0 || len(ran.Done) != 2 {
		t.Fatalf("ran %+v", ran)
	}
	if e.archived(t, loginID) || e.archived(t, secondID) {
		t.Error("a thread stayed archived")
	}
	if e.layout.Snapshot().State.Space("sp-main") != nil {
		t.Error("the space came back")
	}
}
