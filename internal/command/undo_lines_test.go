package command_test

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// shownLines records what the registry shows in threads.
type shownLines struct {
	mu    sync.Mutex
	shown []string // "<thread> <label> <page>"
	marks []string // "<undo> <undone> <note>"
	last  thread.ChangeLine
}

func (l *shownLines) ShowChange(_ context.Context, id string, c thread.ChangeLine) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.shown = append(l.shown, strings.TrimSpace(id+" "+c.Label+" "+c.Page))
	l.last = c
	return nil
}

// lastChange is the line shown last.
func (l *shownLines) lastChange() thread.ChangeLine {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.last
}

func (l *shownLines) MarkUndo(_ context.Context, undoID string, undone bool, note string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	mark := undoID + " kept"
	if undone {
		mark = undoID + " undone"
	}
	l.marks = append(l.marks, strings.TrimSpace(mark+" "+note))
	return nil
}

func (l *shownLines) take() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := l.shown
	l.shown = nil
	return out
}

// pageOf is the own act, with no click of the user's, of a plugin's page in the tab of thread (""
// for none), as the plugin store names it; program is the plugin's program's.
func pageOf(plugin, thread string) command.Context {
	return command.Context{Origin: command.OriginPlugin, Plugin: plugin, PageName: "Project tidy-up", PageThread: thread, ActiveThreadID: thread}
}

// A thread's and a plugin page's own changes show in their thread, before the call answers; the
// user's own, a page's after their click too, keep the toast, and a plugin's in no thread's tab
// shows nowhere but in the palette's Undo….
func TestChangesShowInTheThreadThatMadeThem(t *testing.T) {
	tests := []struct {
		name string
		by   command.Context
		want []string
	}{
		{name: "a thread", by: byThread("s-1"), want: []string{`s-1 Renamed “Shop” to “Store”`}},
		{name: "a plugin's page", by: pageOf("tidy", "s-9"), want: []string{`s-9 Renamed “Shop” to “Store” Project tidy-up`}},
		{name: "a plugin's page in no thread", by: pageOf("tidy", "")},
		{name: "the window", by: window},
		{name: "the command line", by: cli},
		{name: "a page after a click", by: clicked},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newUndoEnv(t)
			lines := &shownLines{}
			e.reg.SetUndoLines(lines)
			res := e.run(t, tt.by, "workspace.rename", map[string]string{"workspace": "Shop", "name": "Store"}, command.Yes("test"))
			if res.Undo == nil {
				t.Fatal("no undo")
			}
			if got := lines.take(); !slices.Equal(got, tt.want) {
				t.Errorf("shown %q, want %q", got, tt.want)
			}
		})
	}
}

// A plugin's undo is its own and the user's: no other plugin, thread or page of no plugin may see
// or use it, and the plugin sees and uses nobody else's.
func TestAPluginsUndoIsItsOwn(t *testing.T) {
	e := newUndoEnv(t)
	its := e.run(t, pageOf("tidy", "s-9"), "workspace.rename", map[string]string{"workspace": "Shop", "name": "Store"}, command.Yes("test"))
	threads := e.run(t, byThread("s-1"), "workspace.rename", map[string]string{"workspace": "Store", "name": "Mall"})
	users := e.run(t, window, "workspace.rename", map[string]string{"workspace": "Mall", "name": "Plaza"})

	for _, tt := range []struct {
		name string
		by   command.Context
		undo *pageapi.Undo
	}{
		{"another plugin", pageOf("other", "s-9"), its.Undo},
		{"a thread", byThread("s-1"), its.Undo},
		{"the plugin, a thread's", pageOf("tidy", "s-9"), threads.Undo},
		{"the plugin, the user's", pageOf("tidy", "s-9"), users.Undo},
		{"the plugin's program, a thread's", pageOf("tidy", ""), threads.Undo},
	} {
		_, err := e.reg.Invoke(t.Context(), tt.by, "undo.run", map[string]string{"undo": tt.undo.UndoID, "reason": "to try it"}, command.Yes("test"))
		if connectCode(err) != pageapi.NotFound {
			t.Errorf("%s took it back: %v", tt.name, err)
		}
	}
	// The plugin's own, and the user's use of it, while the plugin is gone too.
	if _, err := e.reg.Invoke(t.Context(), pageOf("tidy", ""), "undo.run", map[string]string{"undo": users.Undo.UndoID}, command.Yes("test")); connectCode(err) != pageapi.NotFound {
		t.Errorf("the plugin took back the user's: %v", err)
	}
	if ran := e.undo(t, window, its.Undo); len(ran.Refused) != 1 { // renamed twice since
		t.Errorf("the user's use of the plugin's undo: %+v", ran)
	}
}

// A run that did not put everything back tells the change's line what stayed as it is and why; one
// that did is marked undone by the undo store, whoever ran it (undo.Manager.OnUndone).
func TestUndoRunTellsTheLine(t *testing.T) {
	e := newUndoEnv(t)
	lines := &shownLines{}
	e.reg.SetUndoLines(lines)
	its := e.run(t, byThread("s-1"), "workspace.rename", map[string]string{"workspace": "Shop", "name": "Store"})
	e.run(t, window, "workspace.rename", map[string]string{"workspace": "Store", "name": "Mall"})
	e.undo(t, window, its.Undo)
	if len(lines.marks) != 1 || !strings.HasPrefix(lines.marks[0], its.Undo.UndoID+" kept Nothing put back: ") || !strings.Contains(lines.marks[0], "Mall") {
		t.Errorf("marks = %q", lines.marks)
	}

	e.run(t, window, "workspace.rename", map[string]string{"workspace": "Mall", "name": "Store"})
	again := e.run(t, byThread("s-1"), "workspace.rename", map[string]string{"workspace": "Store", "name": "Shop"})
	lines.marks = nil
	e.undo(t, byThread("s-1"), again.Undo)
	if len(lines.marks) != 0 {
		t.Errorf("a run that put everything back noted %q", lines.marks)
	}

	// The user's own undo shows in no thread: nothing is looked for.
	mine := e.run(t, window, "workspace.rename", map[string]string{"workspace": "Store", "name": "Plaza"})
	e.run(t, byThread("s-1"), "workspace.rename", map[string]string{"workspace": "Plaza", "name": "Arcade"})
	e.undo(t, window, mine.Undo)
	if len(lines.marks) != 0 {
		t.Errorf("the user's undo noted %q", lines.marks)
	}
}

// What a page reads with its write: a command with an undo changes thread.read, where a thread's or
// a page's own call of it shows.
func TestCommandsWithAnUndoDeclareTheThread(t *testing.T) {
	reg := newFixture(t).reg
	for _, c := range reg.Declared() {
		if c.Undo != nil && c.Page != nil && !slices.Contains(c.Page.Changes, "thread.read") {
			t.Errorf("%s changes %v, without thread.read", c.Name, c.Page.Changes)
		}
	}
}

// A lead that archives its worker: one line, in the lead's thread (whose call it was, not the
// worker's), saying what the undo does not bring back.
func TestALeadArchivingItsWorkerShowsInTheLeadsThread(t *testing.T) {
	e := newArchiveUndoEnv(t)
	lines := &shownLines{}
	e.reg.SetUndoLines(lines)
	e.thread.Put(thread.Thread{ID: "s-worker", Name: "Worker", ProjectID: "web", ParentID: loginID, State: thread.StateConnected, Status: thread.StatusBusy})
	res, err := e.reg.Invoke(t.Context(), byThread(loginID), "thread.archive", map[string]string{"thread": "s-worker"}, command.Confirmed(true), command.Yes("thread"))
	if err != nil {
		t.Fatal(err)
	}
	if res.Undo == nil || res.Undo.Loses != "Claude was stopped" {
		t.Fatalf("undo %+v, want one that says Claude was stopped", res.Undo)
	}
	if got := lines.take(); !slices.Equal(got, []string{loginID + " Archived “Worker”"}) {
		t.Errorf("shown %q, want one line in the lead's thread", got)
	}
	if c := lines.lastChange(); c.Loses != "Claude was stopped" {
		t.Errorf("the line loses %q", c.Loses)
	}
}
