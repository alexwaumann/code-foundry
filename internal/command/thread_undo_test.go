package command_test

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	loginID  = "s-aaaa00000001" // the thread that seeded's layout has open
	secondID = "s-bbbb00000002"
)

// threadUndoEnv is the thread verbs over the thread store's fake and the layout's, both recording
// their undos in the undo store's database, as the daemon's stores do. The thread "Login" works in
// web and api, follows the workspace w-1 and has the label red.
type threadUndoEnv struct {
	reg    *command.Registry
	undos  *undo.Manager
	thread *threadtest.Fake
	layout *layouttest.Fake
}

func newThreadUndoEnv(t *testing.T, wrap ...func(command.ThreadBackend) command.ThreadBackend) *threadUndoEnv {
	t.Helper()
	d := dbtest.Open(t)
	b := bus.New()
	e := &threadUndoEnv{reg: newRegistry(), undos: undo.New(undo.Options{DB: d}), thread: threadtest.New(b), layout: layouttest.New(b)}
	e.thread.DB, e.layout.DB = d, d
	e.thread.Put(thread.Thread{ID: loginID, Name: "Login", ProjectID: "web", ProjectIDs: []string{"api", "web"}, WorkspaceID: "w-1", Labels: []string{"red"},
		Model: "claude-opus-5-5[1m]", Effort: "medium", PermissionMode: thread.PermissionAuto, State: thread.StateDisconnected})
	e.thread.Put(thread.Thread{ID: secondID, Name: "Other", ProjectID: "web", State: thread.StateDisconnected})
	e.layout.Put(seeded())
	var tb command.ThreadBackend = api.NewThread(e.thread, b)
	for _, w := range wrap {
		tb = w(tb)
	}
	if err := errors.Join(
		command.RegisterUndo(e.reg, e.undos, plugin.CommandErrorCode),
		command.RegisterThread(e.reg, tb),
		command.RegisterThreadLifecycle(e.reg, tb, &commandtest.Emitter{}),
		command.RegisterLayout(e.reg, command.LayoutDeps{Layout: e.layout, Thread: tb}),
	); err != nil {
		t.Fatal(err)
	}
	e.undos.SetRules(e.reg.UndoRules())
	return e
}

func (e *threadUndoEnv) run(t *testing.T, name string, args map[string]string) command.Result {
	t.Helper()
	res, err := e.reg.Invoke(t.Context(), window, name, args)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return res
}

// undo takes u back from the window, as its toast's Undo does.
func (e *threadUndoEnv) undo(t *testing.T, u *pageapi.Undo) pageapi.UndoRan {
	t.Helper()
	if u == nil {
		t.Fatal("the answer has no undo")
	}
	ran, _ := e.run(t, "undo.run", map[string]string{"undo": u.UndoID}).JSON.(pageapi.UndoRan)
	return ran
}

// login is the thread as it stands: name, model, effort, permission, budget, labels, projects, workspace.
func (e *threadUndoEnv) login(t *testing.T) string {
	t.Helper()
	s, err := e.thread.Get(t.Context(), loginID)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join([]string{s.Name, s.Model, s.Effort, s.PermissionMode.Flag(), strconv.FormatFloat(s.BudgetUSD, 'f', -1, 64),
		strings.Join(s.Labels, ","), strings.Join(s.Projects(), ","), s.WorkspaceID}, " ")
}

const loginAtFirst = "Login claude-opus-5-5[1m] medium auto 0 red api,web w-1"

// Each verb's change is one undo in the window's answer, named as the toast says it, and the undo
// puts all of it back.
func TestThreadChangesUndo(t *testing.T) {
	tests := []struct {
		name  string
		cmd   string
		args  map[string]string
		label string
		after string
	}{
		{"rename", "thread.rename", map[string]string{"name": "Sign in"}, "Renamed “Login” to “Sign in”", "Sign in claude-opus-5-5[1m] medium auto 0 red api,web w-1"},
		{"model", "thread.edit", map[string]string{"model": "claude-sonnet-5-5[1m]"}, "Set “Login” to Sonnet 5.5", "Login claude-sonnet-5-5[1m] medium auto 0 red api,web w-1"},
		{"permission", "thread.edit", map[string]string{"permission": "supervised"}, "Set “Login” to run supervised", "Login claude-opus-5-5[1m] medium manual 0 red api,web w-1"},
		{"budget", "thread.edit", map[string]string{"budget": "5"}, "Set the budget of “Login” to $5", "Login claude-opus-5-5[1m] medium auto 5 red api,web w-1"},
		{"a label", "thread.edit", map[string]string{"add-label": "blue"}, "Labelled “Login” blue", "Login claude-opus-5-5[1m] medium auto 0 blue,red api,web w-1"},
		{"no workspace", "thread.edit", map[string]string{"workspace": "none"}, "Made “Login” follow no workspace", "Login claude-opus-5-5[1m] medium auto 0 red api,web "},
		{"several", "thread.edit", map[string]string{"effort": "high", "remove-label": "red", "model": "claude-sonnet-5-5[1m]"}, "Edited “Login”", "Login claude-sonnet-5-5[1m] high auto 0  api,web w-1"},
		{"project out", "thread.project.remove", map[string]string{"project": "api"}, "Removed api from “Login”", "Login claude-opus-5-5[1m] medium auto 0 red web "},
		{"project in", "thread.project.add", map[string]string{"project": "lib"}, "Added lib to “Login”", "Login claude-opus-5-5[1m] medium auto 0 red api,lib,web "},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newThreadUndoEnv(t)
			args := map[string]string{"thread": loginID}
			for k, v := range tt.args {
				args[k] = v
			}
			res := e.run(t, tt.cmd, args)
			if res.Undo == nil || res.Undo.Label != tt.label || res.Undo.Class != pageapi.UndoExact {
				t.Fatalf("undo %+v, want %q", res.Undo, tt.label)
			}
			if got := e.login(t); got != tt.after {
				t.Fatalf("after: %q, want %q", got, tt.after)
			}
			if ran := e.undo(t, res.Undo); len(ran.Refused) != 0 {
				t.Fatalf("refused %+v", ran.Refused)
			}
			if got := e.login(t); got != loginAtFirst {
				t.Errorf("put back: %q, want %q", got, loginAtFirst)
			}
			if list, _ := e.undos.List(t.Context(), undo.User); len(list) != 0 {
				t.Errorf("undos %+v after the undo: a way back records none", list)
			}
		})
	}
}

// A part that moved on since is left as it is, and said; the rest goes back.
func TestThreadUndoLeavesWhatMovedOn(t *testing.T) {
	e := newThreadUndoEnv(t)
	res := e.run(t, "thread.edit", map[string]string{"thread": loginID, "model": "claude-sonnet-5-5[1m]", "add-label": "blue"})
	e.run(t, "thread.edit", map[string]string{"thread": loginID, "model": "claude-haiku-5-5[1m]"})
	ran := e.undo(t, res.Undo)
	if len(ran.Refused) != 1 || ran.Refused[0].Part != "model" || ran.Refused[0].Code != pageapi.Changed || !strings.Contains(ran.Refused[0].Error, "it uses Haiku 5.5 since") {
		t.Fatalf("refused %+v, want the model, which moved on", ran.Refused)
	}
	if got := e.login(t); got != "Login claude-haiku-5-5[1m] medium auto 0 red api,web w-1" {
		t.Errorf("after: %q", got)
	}
}

// failingBackend fails thread.edit's effort, and with failRollback the labels' put-back too.
type failingBackend struct {
	command.ThreadBackend
	failRollback bool
}

func (f failingBackend) SetEffort(context.Context, string, string) (*v1.Thread, error) {
	return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the setup is not done"))
}

func (f failingBackend) Label(ctx context.Context, p command.LabelThreadParams) (*v1.Thread, error) {
	if f.failRollback && p.Clear {
		return nil, connect.NewError(connect.CodeInternal, errors.New("no"))
	}
	return f.ThreadBackend.Label(ctx, p)
}

// thread.edit that fails puts back what it changed: then it has no undo. When it cannot, the undo
// of what stayed changed is kept, in undo.list.
func TestThreadEditThatFails(t *testing.T) {
	for _, failRollback := range []bool{false, true} {
		e := newThreadUndoEnv(t, func(b command.ThreadBackend) command.ThreadBackend { return failingBackend{b, failRollback} })
		_, err := e.reg.Invoke(t.Context(), window, "thread.edit", map[string]string{"thread": loginID, "add-label": "blue", "effort": "high"})
		if err == nil {
			t.Fatal("the edit went through")
		}
		list, _ := e.undos.List(t.Context(), undo.User)
		switch {
		case !failRollback && len(list) != 0:
			t.Errorf("put back, and undos %+v", list)
		case failRollback && (len(list) != 1 || len(list[0].Parts) != 1 || list[0].Parts[0].ID != "label:blue"):
			t.Errorf("the label stayed, and undos %+v, want its undo", list)
		case failRollback:
			e.undo(t, &pageapi.Undo{UndoID: list[0].ID})
			if got := e.login(t); got != loginAtFirst {
				t.Errorf("put back: %q", got)
			}
		}
	}
}

// Moving threads to a space is one undo, however many move; each goes back to where it was, and
// one that moved on since stays.
func TestSpaceMoveUndo(t *testing.T) {
	e := newThreadUndoEnv(t)
	res := e.run(t, "thread.space.move", map[string]string{"thread": loginID, "space": "sp-two"})
	if res.Undo == nil || res.Undo.Label != "Moved “Login” to “Two”" {
		t.Fatalf("undo %+v", res.Undo)
	}
	e.undo(t, res.Undo)
	if sp := e.layout.Snapshot().State.SpaceOf(loginID); sp != "sp-main" {
		t.Errorf("Login is in %s after the undo", sp)
	}

	res = e.run(t, "thread.space.move", map[string]string{"thread": loginID + "," + secondID, "space": "sp-two"})
	if res.Undo == nil || res.Undo.Label != "Moved 2 threads to “Two”" {
		t.Fatalf("undo %+v", res.Undo)
	}
	u, err := e.undos.Get(t.Context(), res.Undo.UndoID, undo.User)
	if err != nil || len(u.Parts) != 2 {
		t.Fatalf("one undo with a part for each thread: %+v %v", u, err)
	}
	if _, err := e.layout.Apply(t.Context(), &core.MoveThreadToSpace{Thread: secondID, Space: "sp-main"}, layoutstore.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	e.run(t, "space.new", map[string]string{"name": "Three"})
	three := ""
	for _, sp := range e.layout.Snapshot().State.Spaces {
		if sp.Name == "Three" {
			three = sp.ID
		}
	}
	if _, err := e.layout.Apply(t.Context(), &core.MoveThreadToSpace{Thread: loginID, Space: three}, layoutstore.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	ran := e.undo(t, res.Undo)
	if !slices.Equal(ran.Done, []string{secondID}) || len(ran.Refused) != 1 || !strings.Contains(ran.Refused[0].Error, "it is in space Three since") {
		t.Errorf("ran %+v: second is back already, Login moved on", ran)
	}
}

// A thread's tab renames the thread, and its undo is the rename's.
func TestTabRenameUndo(t *testing.T) {
	e := newThreadUndoEnv(t)
	res := e.run(t, "tab.rename", map[string]string{"tab": "t-a", "name": "Sign in"})
	if res.Undo == nil || res.Undo.Label != "Renamed “Login” to “Sign in”" || res.Undo.Class != pageapi.UndoExact {
		t.Fatalf("undo %+v", res.Undo)
	}
	if ran := e.undo(t, res.Undo); len(ran.Refused) != 0 {
		t.Fatalf("refused %+v", ran.Refused)
	}
	if got := e.login(t); got != loginAtFirst {
		t.Errorf("put back: %q, want %q", got, loginAtFirst)
	}
}
