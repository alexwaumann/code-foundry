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
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// deleteEnv is project.delete over a project made by New Project, with the undo backed by p as
// project.remove's is.
type deleteEnv struct {
	reg   *command.Registry
	undos *undo.Manager
	p     *commandtest.Project
	n     *commandtest.NewProjects
	now   time.Time
	queue *userQueue
}

func newDeleteEnv(t *testing.T, removals bool) *deleteEnv {
	t.Helper()
	e := &deleteEnv{now: time.Now(), queue: &userQueue{}}
	e.p = &commandtest.Project{
		Projects: []*v1.Project{{Id: "r1", Name: "app", Path: "/p/app", Git: true}},
		Removal:  command.ProjectRemoval{Name: "app"},
	}
	e.n = &commandtest.NewProjects{DeletedParts: []undo.Part{
		{ID: "project:r1", Data: json.RawMessage(`{"id":"r1","path":"/p/app","name":"app","registeredAt":1,"held":"/h/x/app"}`)},
		{ID: "action:a1", Data: json.RawMessage(`{"project":"r1","action":{"id":"a1","projectId":"r1","name":"Deploy","command":"TOKEN=hunter2 ./deploy"}}`)},
	}}
	e.reg = newRegistry()
	e.reg.SetUserQueue(e.queue)
	e.undos = undo.New(undo.Options{DB: dbtest.Open(t), Now: func() time.Time { return e.now }})
	deps := command.NewProjectDeps{Backend: e.n, Deletable: func(command.Context) bool { return true }}
	if removals {
		deps.Removals = e.p
	}
	if err := errors.Join(command.RegisterUndo(e.reg, e.undos, plugin.CommandErrorCode), command.RegisterProject(e.reg, e.p, nil),
		command.RegisterNewProjects(e.reg, deps)); err != nil {
		t.Fatal(err)
	}
	e.undos.SetRules(e.reg.UndoRules())
	return e
}

func (e *deleteEnv) deleted() bool {
	return slices.ContainsFunc(e.n.Requests(), func(r any) bool { _, ok := r.(commandtest.DeleteProject); return ok })
}

// A delete keeps its question everywhere, the window's toast too: what goes is a folder with the
// user's work in it. Asked and answered, it records its undo, which brings the project back part
// by part through project.restore, and says where the folder is until then. The Add Project
// dialog's cleanup (untouched) and a daemon without the removal's undo record none.
func TestProjectDeleteUndo(t *testing.T) {
	for _, tt := range []struct {
		name string
		by   command.Context
		want string // "question" or "queued"
	}{
		{"the window", window, "question"},
		{"a page after a click", clicked, "question"},
		{"the terminal", cli, "question"},
		{"a thread", byThread("s-1"), "queued"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newDeleteEnv(t, true)
			args := map[string]string{"project": "r1"}
			if tt.by.Agent {
				args["reason"] = "to try it"
			}
			_, err := e.reg.Invoke(t.Context(), tt.by, "project.delete", args)
			got := ""
			switch {
			case asked(err) != nil:
				got = "question"
			case err != nil:
				t.Fatal(err)
			case e.queue.take() != nil:
				got = "queued"
			}
			if got != tt.want || e.deleted() {
				t.Fatalf("%s (deleted %v), want %s before anything goes", got, e.deleted(), tt.want)
			}
		})
	}

	t.Run("answered, it records its undo", func(t *testing.T) {
		e := newDeleteEnv(t, true)
		res, err := e.reg.Invoke(t.Context(), window, "project.delete", map[string]string{"project": "r1"}, command.Confirmed(true))
		if err != nil || res.Undo == nil || res.Undo.Label != "Deleted project “app”" || res.Undo.Class != pageapi.UndoExact {
			t.Fatalf("undo %+v, %v", res.Undo, err)
		}
		if res.Message != "deleted app: its folder goes to the Trash when its undo runs out" {
			t.Errorf("message %q", res.Message)
		}
		if raw, _ := json.Marshal(res); strings.Contains(string(raw), "hunter2") {
			t.Errorf("answered %s", raw)
		}
		back, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
		if err != nil {
			t.Fatal(err)
		}
		if ran := back.JSON.(pageapi.UndoRan); !slices.Equal(ran.Done, []string{"project:r1", "action:a1"}) {
			t.Errorf("ran %+v", ran)
		}
		if len(e.p.Restored) != 2 || e.p.Restored[0].ID != "project:r1" {
			t.Errorf("restored %v", e.p.Restored)
		}
	})

	t.Run("what runs is lost, and says so", func(t *testing.T) {
		e := newDeleteEnv(t, true)
		e.p.Removal.Running = 1
		res, err := e.reg.Invoke(t.Context(), window, "project.delete", map[string]string{"project": "r1"}, command.Confirmed(true))
		if err != nil || res.Undo == nil || res.Undo.Loses != "Its running action was stopped" || res.Undo.Class != pageapi.UndoCompensating {
			t.Errorf("undo %+v, %v", res.Undo, err)
		}
	})

	t.Run("its end finishes what it held", func(t *testing.T) {
		e := newDeleteEnv(t, true)
		if _, err := e.reg.Invoke(t.Context(), window, "project.delete", map[string]string{"project": "r1"}, command.Confirmed(true)); err != nil {
			t.Fatal(err)
		}
		e.now = e.now.Add(undo.For + time.Second)
		e.undos.Sweep(t.Context())
		if len(e.p.Finished) != 2 || e.p.Finished[0].ID != "project:r1" {
			t.Errorf("finished %v", e.p.Finished)
		}
	})

	t.Run("no undo", func(t *testing.T) {
		for name, tc := range map[string]struct {
			removals bool
			args     map[string]string
		}{
			"the Add Project dialog's cleanup": {true, map[string]string{"project": "r1", "untouched": "true"}},
			"without the removal's undo":       {false, map[string]string{"project": "r1"}},
		} {
			e := newDeleteEnv(t, tc.removals)
			res, err := e.reg.Invoke(t.Context(), window, "project.delete", tc.args, command.Confirmed(true))
			if err != nil || res.Undo != nil || res.Message != "deleted app: its folder is in the Trash" || !e.deleted() {
				t.Errorf("%s: undo %+v, message %q, deleted %v, %v", name, res.Undo, res.Message, e.deleted(), err)
			}
		}
	})
}
