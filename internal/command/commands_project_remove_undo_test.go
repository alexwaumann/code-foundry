package command_test

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// removalEnv is project.remove over p, with an undo store whose clock the test moves.
type removalEnv struct {
	reg   *command.Registry
	undos *undo.Manager
	p     *commandtest.Project
	now   time.Time
	queue *userQueue
}

func newRemovalEnv(t *testing.T) *removalEnv {
	t.Helper()
	e := &removalEnv{now: time.Now(), queue: &userQueue{}}
	// The action's command holds what a user may keep secret: nothing may show it.
	e.p = &commandtest.Project{
		Projects: []*v1.Project{{Id: "r1", Name: "app", Git: true}},
		Removal:  command.ProjectRemoval{Name: "app"},
		RemovedParts: []undo.Part{
			{ID: "project:r1", Data: json.RawMessage(`{"id":"r1","path":"/src/app","name":"app","registeredAt":1}`)},
			{ID: "action:a1", Data: json.RawMessage(`{"project":"r1","action":{"id":"a1","projectId":"r1","name":"Deploy","command":"TOKEN=hunter2 ./deploy"}}`)},
		},
	}
	e.reg = newRegistry()
	e.reg.SetUserQueue(e.queue)
	e.undos = undo.New(undo.Options{DB: dbtest.Open(t), Now: func() time.Time { return e.now }})
	if err := errors.Join(command.RegisterUndo(e.reg, e.undos, plugin.CommandErrorCode), command.RegisterProject(e.reg, e.p, nil)); err != nil {
		t.Fatal(err)
	}
	e.undos.SetRules(e.reg.UndoRules())
	return e
}

// remove removes app in the window, which asks nothing.
func (e *removalEnv) remove(t *testing.T) command.Result {
	t.Helper()
	res, err := e.reg.Invoke(t.Context(), window, "project.remove", map[string]string{"project": "app"})
	if err != nil || res.Undo == nil {
		t.Fatalf("undo %+v, %v", res.Undo, err)
	}
	return res
}

func (e *removalEnv) unregistered() bool {
	return slices.ContainsFunc(e.p.Requests(), func(r any) bool { _, ok := r.(commandtest.UnregisterProject); return ok })
}

// Removing a project asks only where its undo cannot bring everything back: the terminal, where
// no toast shows it, and a project whose action runs or terminals the removal stops (its plan
// says so, which makes the undo compensating). A removal too large to record asks, and goes on
// without an undo. In the window it runs at once, and its undo puts back each part through
// project.restore, which nobody calls alone. Nothing of the parts shows: not in the answer, the
// list or an error.
func TestProjectRemoveUndo(t *testing.T) {
	for _, tt := range []struct {
		name string
		by   command.Context
		want string // "runs", "question" or "queued"
	}{
		{"the window", window, "runs"},
		{"a page after a click", clicked, "runs"},
		{"the terminal", cli, "question"},
		{"a thread", byThread("s-1"), "queued"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newRemovalEnv(t)
			args := map[string]string{"project": "app"}
			if tt.by.Agent {
				args["reason"] = "to try it"
			}
			res, err := e.reg.Invoke(t.Context(), tt.by, "project.remove", args)
			got := "runs"
			switch {
			case asked(err) != nil:
				got = "question"
			case err != nil:
				t.Fatal(err)
			case e.queue.take() != nil:
				got = "queued"
			}
			if got != tt.want {
				t.Fatalf("%s, want %s", got, tt.want)
			}
			if got != "runs" {
				if e.unregistered() {
					t.Error("unregistered before the answer")
				}
				return
			}
			if res.Undo == nil || res.Undo.Label != "Removed project “app”" || res.Undo.Class != pageapi.UndoExact || res.Undo.Loses != "" {
				t.Fatalf("undo %+v", res.Undo)
			}
		})
	}

	t.Run("what runs keeps the question", func(t *testing.T) {
		for running, loses := range map[[2]int]string{
			{1, 0}: "Its running action was stopped", {3, 0}: "Its running actions were stopped",
			{0, 1}: "Its open terminal was closed", {0, 2}: "Its open terminals were closed", {1, 1}: "Its running actions and open terminals were stopped",
		} {
			e := newRemovalEnv(t)
			e.p.Removal.Running, e.p.Removal.Terminals = running[0], running[1]
			if _, err := e.reg.Invoke(t.Context(), window, "project.remove", map[string]string{"project": "app"}); asked(err) == nil {
				t.Fatalf("%v running: %v, want the question", running, err)
			}
			res, err := e.reg.Invoke(t.Context(), window, "project.remove", map[string]string{"project": "app"}, command.Confirmed(true))
			if err != nil || res.Undo == nil || res.Undo.Loses != loses || res.Undo.Class != pageapi.UndoCompensating {
				t.Errorf("%v running: undo %+v, %v", running, res.Undo, err)
			}
		}
	})

	t.Run("too large to record", func(t *testing.T) {
		e := newRemovalEnv(t)
		e.p.RemovalErr = errors.New("too large to record: over 256 KiB")
		if _, err := e.reg.Invoke(t.Context(), window, "project.remove", map[string]string{"project": "app"}); asked(err) == nil {
			t.Fatalf("%v, want the question", err)
		}
		res, err := e.reg.Invoke(t.Context(), window, "project.remove", map[string]string{"project": "app"}, command.Confirmed(true))
		if err != nil || res.Undo != nil || !e.unregistered() || !slices.ContainsFunc(res.Warnings, func(w string) bool { return strings.Contains(w, "too large") }) {
			t.Errorf("undo %+v, warnings %v, unregistered %v, %v", res.Undo, res.Warnings, e.unregistered(), err)
		}
	})

	t.Run("the undo puts back each part, and shows none", func(t *testing.T) {
		e := newRemovalEnv(t)
		res, err := e.reg.Invoke(t.Context(), window, "project.remove", map[string]string{"project": "app"})
		if err != nil || res.Undo == nil {
			t.Fatalf("undo %+v, %v", res.Undo, err)
		}
		// What the list and the events stream show of each undo (pageop's undo.list, the api's
		// UndoToProto) is its public form.
		list, err := e.undos.List(t.Context(), undo.User)
		if err != nil || len(list) != 1 {
			t.Fatalf("list %v, %v", list, err)
		}
		shown, _ := json.Marshal([]any{command.PublicUndo(list[0]), res})
		if strings.Contains(string(shown), "hunter2") || !strings.Contains(string(shown), "Removed project") {
			t.Errorf("shows %s", shown)
		}
		back, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
		if err != nil {
			t.Fatal(err)
		}
		ran := back.JSON.(pageapi.UndoRan)
		if !slices.Equal(ran.Done, []string{"project:r1", "action:a1"}) || len(ran.Refused) != 0 {
			t.Errorf("ran %+v", ran)
		}
		if got := len(e.p.Restored); got != 2 || e.p.Restored[0].ID != "project:r1" {
			t.Errorf("restored %v", e.p.Restored)
		}
		if raw, _ := json.Marshal(back.JSON); strings.Contains(string(raw)+back.Message, "hunter2") {
			t.Errorf("undo.run answered %s", raw)
		}
	})

	t.Run("a refused part says why, not what it held", func(t *testing.T) {
		e := newRemovalEnv(t)
		e.p.RemovedWhere = map[string]undo.Where{"action:a1": undo.Moved}
		res := e.remove(t)
		back, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
		if err != nil {
			t.Fatal(err)
		}
		ran := back.JSON.(pageapi.UndoRan)
		if !slices.Equal(ran.Done, []string{"project:r1"}) || len(ran.Refused) != 1 || strings.Contains(ran.Refused[0].Error, "hunter2") {
			t.Errorf("ran %+v", ran)
		}
	})

	t.Run("a project whose folder is not there now waits for another try", func(t *testing.T) {
		e := newRemovalEnv(t)
		e.p.RemovedParts = append(e.p.RemovedParts, undo.Part{ID: "member:w1", Data: json.RawMessage(`{"workspace":"w1","field":"member","project":"r1","before":"in","after":"out"}`)})
		notThere := refuse.Passing("its folder is not at /src/app now")
		e.p.RestoreRefused = map[string]error{"project:r1": notThere, "action:a1": notThere, "member:w1": notThere}
		res := e.remove(t)
		back, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
		if err != nil {
			t.Fatal(err)
		}
		ran := back.JSON.(pageapi.UndoRan)
		if want := []string{"project:r1", "action:a1", "member:w1"}; len(ran.Done) != 0 || !slices.Equal(ran.Kept, want) {
			t.Fatalf("ran %+v, want every part kept", ran)
		}
		if list, _ := e.undos.List(t.Context(), undo.User); len(list) != 1 {
			t.Fatalf("undos %v: the undo went", list)
		}
		e.p.RestoreRefused = nil // its folder is back
		back, err = e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
		if err != nil {
			t.Fatal(err)
		}
		if ran := back.JSON.(pageapi.UndoRan); !slices.Equal(ran.Done, []string{"project:r1", "action:a1", "member:w1"}) {
			t.Errorf("ran %+v on the next try", ran)
		}
	})

	t.Run("its end finishes what it held", func(t *testing.T) {
		e := newRemovalEnv(t)
		e.remove(t)
		e.now = e.now.Add(undo.For + time.Second)
		e.undos.Sweep(t.Context())
		if got := len(e.p.Finished); got != 2 {
			t.Errorf("finished %v, want both parts (each decides for itself)", e.p.Finished)
		}
	})

	t.Run("project.restore alone", func(t *testing.T) {
		e := newRemovalEnv(t)
		e.remove(t)
		for name, by := range map[string]command.Context{"the window": window, "the terminal": cli, "a thread": byThread("s-1")} {
			_, err := e.reg.Invoke(t.Context(), by, "project.restore", map[string]string{"project": "r1"}, command.Confirmed(true))
			var absent *command.AbsentError
			if !errors.As(err, &absent) || !absent.Internal {
				t.Errorf("%s: %v", name, err)
			}
		}
		if len(e.p.Restored) != 0 {
			t.Errorf("restored %v", e.p.Restored)
		}
	})
}
