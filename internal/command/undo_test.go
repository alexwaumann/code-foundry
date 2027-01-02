package command_test

import (
	"errors"
	"io"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/held"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// undoEnv is a registry over a real workspace store and undo store in one database, as the
// daemon has them: the workspace "Shop" holds web and api, and starts new threads in web.
type undoEnv struct {
	reg   *command.Registry
	undos *undo.Manager
	ws    *workspace.Manager
	queue *userQueue
	held  string // where the workspace store puts a removed workspace's folder aside
	trash string // the Trash the end of its undo moves the folder on to
	// later moves the undo store's clock on from time.Now.
	later time.Duration
}

var (
	window = command.Context{Window: true, ActiveView: "projects"}
	cli    = command.Context{Origin: command.OriginCLI}
	// clicked is a page's act that the window relays after a click in it.
	clicked = command.Context{ActiveThreadID: "s-1", Window: true, Origin: command.OriginPage, AfterClick: true}
)

func newUndoEnv(t *testing.T) *undoEnv {
	t.Helper()
	ctx := t.Context()
	d := dbtest.Open(t)
	pf := projecttest.New(nil)
	pf.Put(project.Project{ID: "r-web", Name: "web", Path: "/src/web", Git: true})
	pf.Put(project.Project{ID: "r-api", Name: "api", Path: "/src/api", Git: true})
	pf.Put(project.Project{ID: "r-docs", Name: "docs", Path: "/src/docs"})
	trash := t.TempDir()
	toTrash := func(path string) (string, error) {
		to := filepath.Join(trash, filepath.Base(path))
		return to, os.Rename(path, to)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	aside := filepath.Join(t.TempDir(), "held")
	ws, err := workspace.New(ctx, workspace.Options{DB: d, Projects: pf, Dir: t.TempDir(), Home: t.TempDir(),
		Held: held.Place{Dir: aside, Trash: toTrash, Log: log}, Log: log})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ws.Create(ctx, workspace.CreateOptions{Name: "Shop", Members: []string{"web", "api"}, DefaultPrimary: "web"}); err != nil {
		t.Fatal(err)
	}
	e := &undoEnv{reg: newRegistry(), ws: ws, queue: &userQueue{}, held: aside, trash: trash}
	e.undos = undo.New(undo.Options{DB: d, Now: func() time.Time { return time.Now().Add(e.later) }})
	e.reg.SetUserQueue(e.queue)
	if err := errors.Join(command.RegisterUndo(e.reg, e.undos, plugin.CommandErrorCode), command.RegisterWorkspace(e.reg, api.NewWorkspace(ws), nil)); err != nil {
		t.Fatal(err)
	}
	e.undos.SetRules(e.reg.UndoRules())
	return e
}

// shop is the workspace as it stands: its members (sorted), where new threads start and its name.
func (e *undoEnv) shop(t *testing.T) string {
	t.Helper()
	for _, w := range e.ws.Snapshot().Workspaces {
		return strings.Join(slices.Sorted(slices.Values(w.Members)), ",") + " " + w.DefaultPrimary + " " + w.Name
	}
	t.Fatal("no workspace")
	return ""
}

func (e *undoEnv) run(t *testing.T, by command.Context, name string, args map[string]string, opts ...command.InvokeOption) command.Result {
	t.Helper()
	res, err := e.reg.Invoke(t.Context(), by, name, args, opts...)
	if err != nil {
		t.Fatalf("%s %v: %v", name, args, err)
	}
	return res
}

func (e *undoEnv) undo(t *testing.T, by command.Context, u *pageapi.Undo, opts ...command.InvokeOption) pageapi.UndoRan {
	t.Helper()
	if u == nil {
		t.Fatal("the answer has no undo")
	}
	res := e.run(t, by, "undo.run", map[string]string{"undo": u.UndoID}, opts...)
	ran, ok := res.JSON.(pageapi.UndoRan)
	if !ok {
		t.Fatalf("undo.run answered %T", res.JSON)
	}
	return ran
}

// Taking a project out of a workspace asks where the answer cannot offer the undo that brings it
// back: the terminal, a thread. In the window, and in a page the user clicked, the toast does.
func TestRemovingAMemberAsksUnlessTheToastCanTakeItBack(t *testing.T) {
	args := map[string]string{"workspace": "Shop", "remove-project": "api"}
	tests := []struct {
		name string
		by   command.Context
		want string // "runs", "question" or "queued"
	}{
		{"the window", window, "runs"},
		{"a page after a click", clicked, "runs"},
		{"the terminal", cli, "question"},
		{"a thread", byThread("s-1"), "queued"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newUndoEnv(t)
			a := maps.Clone(args)
			if tt.by.Agent {
				a["reason"] = "to try it" // what the card says
			}
			res, err := e.reg.Invoke(t.Context(), tt.by, "workspace.edit", a)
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
				if s := e.shop(t); s != "r-api,r-web r-web Shop" {
					t.Errorf("shop is %s after a question", s)
				}
				return
			}
			if res.Undo == nil || res.Undo.Label != "Removed api from “Shop”" || res.Undo.Class != pageapi.UndoExact {
				t.Fatalf("undo %+v", res.Undo)
			}
		})
	}
}

// What the undo puts back, once, with nothing recorded for the way back.
func TestUndoPutsItBackOnce(t *testing.T) {
	e := newUndoEnv(t)
	res := e.run(t, window, "workspace.edit", map[string]string{"workspace": "Shop", "remove-project": "web", "add-project": "docs", "name": "Store"})
	if s := e.shop(t); s != "r-api,r-docs r-api Store" {
		t.Fatalf("shop is %s", s)
	}
	ran := e.undo(t, window, res.Undo)
	if len(ran.Refused) != 0 || len(ran.Done) != 4 {
		t.Errorf("ran %+v", ran)
	}
	if s := e.shop(t); s != "r-api,r-web r-web Shop" {
		t.Errorf("shop is %s after the undo", s)
	}
	if list, _ := e.undos.List(t.Context(), undo.User); len(list) != 0 {
		t.Errorf("undos %+v after the undo, want none: a way back records none", list)
	}
	_, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
	if !strings.Contains(err.Error(), "was used already") || connectCode(err) != pageapi.NotFound {
		t.Errorf("a second undo: %v", err)
	}
}

// Each part is put back only where the workspace still stands as the change left it.
func TestUndoLeavesWhatChangedSince(t *testing.T) {
	t.Run("put back by hand", func(t *testing.T) {
		e := newUndoEnv(t)
		res := e.run(t, window, "workspace.edit", map[string]string{"workspace": "Shop", "remove-project": "api"})
		e.run(t, window, "workspace.edit", map[string]string{"workspace": "Shop", "add-project": "api"})
		if ran := e.undo(t, window, res.Undo); len(ran.Done) != 1 || len(ran.Refused) != 0 {
			t.Errorf("ran %+v, want api done: it is back already", ran)
		}
	})
	t.Run("renamed since", func(t *testing.T) {
		e := newUndoEnv(t)
		first := e.run(t, window, "workspace.rename", map[string]string{"workspace": "Shop", "name": "Store"})
		e.run(t, window, "workspace.rename", map[string]string{"workspace": "Store", "name": "Mall"})
		res, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": first.Undo.UndoID})
		if err != nil {
			t.Fatal(err)
		}
		ran := res.JSON.(pageapi.UndoRan)
		if len(ran.Refused) != 1 || ran.Refused[0].Code != pageapi.Changed || !strings.Contains(ran.Refused[0].Error, "Mall") || res.ExitCode != 1 {
			t.Errorf("ran %+v exit %d", ran, res.ExitCode)
		}
		if s := e.shop(t); !strings.HasSuffix(s, " Mall") {
			t.Errorf("shop is %s", s)
		}
	})
	t.Run("new threads start elsewhere since", func(t *testing.T) {
		e := newUndoEnv(t)
		res := e.run(t, window, "workspace.edit", map[string]string{"workspace": "Shop", "remove-project": "web"}) // api is the default now
		e.run(t, window, "workspace.edit", map[string]string{"workspace": "Shop", "add-project": "docs", "primary": "docs"})
		ran := e.undo(t, window, res.Undo)
		if !slices.Equal(ran.Done, []string{"r-web"}) || len(ran.Refused) != 1 || ran.Refused[0].Part != "primary" {
			t.Errorf("ran %+v, want web back and the default left on docs", ran)
		}
		if s := e.shop(t); s != "r-api,r-docs,r-web r-docs Shop" {
			t.Errorf("shop is %s", s)
		}
	})
}

// Whose undo it is: the user may take back their own and a thread's, a thread only its own, and
// a call that names nobody gets none.
func TestWhoMayUseAnUndo(t *testing.T) {
	e := newUndoEnv(t)
	mine := e.run(t, window, "workspace.rename", map[string]string{"workspace": "Shop", "name": "Store"})
	_, err := e.reg.Invoke(t.Context(), byThread("s-1"), "undo.run", map[string]string{"undo": mine.Undo.UndoID, "reason": "to try it"})
	if connectCode(err) != pageapi.NotFound {
		t.Errorf("a thread took back the user's undo: %v", err)
	}

	its := e.run(t, byThread("s-1"), "workspace.rename", map[string]string{"workspace": "Store", "name": "Mall"})
	if its.Undo == nil {
		t.Fatal("a thread's rename has no undo")
	}
	if list, _ := e.undos.List(t.Context(), undo.ThreadPrincipal("s-1")); len(list) != 1 {
		t.Errorf("the thread has %d undos, want its own", len(list))
	}
	if _, err := e.reg.Invoke(t.Context(), byThread("s-2"), "undo.run", map[string]string{"undo": its.Undo.UndoID, "reason": "to try it"}); connectCode(err) != pageapi.NotFound {
		t.Errorf("another thread took it back: %v", err)
	}
	e.undo(t, window, its.Undo) // the user may take back what a thread did
	if s := e.shop(t); !strings.HasSuffix(s, " Store") {
		t.Errorf("shop is %s", s)
	}

	plugin := command.Context{Window: true, Origin: command.OriginPlugin}
	if res := e.run(t, plugin, "workspace.rename", map[string]string{"workspace": "Store", "name": "Mall"}, command.Yes("plugin")); res.Undo != nil {
		t.Errorf("a plugin's call got the undo %+v, which nobody could use", res.Undo)
	}
}

// A thread's undo asks where its way back would: taking out the project that the thread added
// waits for the user, with that call's question, and the undo stays until it is answered.
func TestAThreadsUndoAsksAsItsWayBackWould(t *testing.T) {
	e := newUndoEnv(t)
	res := e.run(t, byThread("s-1"), "workspace.edit", map[string]string{"workspace": "Shop", "add-project": "docs"})
	if e.queue.take() != nil {
		t.Fatal("adding a project asked")
	}
	if _, err := e.reg.Invoke(t.Context(), byThread("s-1"), "undo.run", map[string]string{"undo": res.Undo.UndoID, "reason": "to try it"}); err != nil {
		t.Fatal(err)
	}
	a := e.queue.take()
	if a == nil || !strings.Contains(a.Title, "docs") {
		t.Fatalf("asked %+v, want the question of taking docs out", a)
	}
	if s := e.shop(t); s != "r-api,r-docs,r-web r-web Shop" {
		t.Errorf("shop is %s before the answer", s)
	}
	if _, err := e.undos.Get(t.Context(), res.Undo.UndoID, undo.ThreadPrincipal("s-1")); err != nil {
		t.Errorf("the undo is gone before the answer: %v", err)
	}
	if _, err := e.reg.CarryOut(t.Context(), "s-1", *a.Call); err != nil {
		t.Fatal(err)
	}
	if s := e.shop(t); s != "r-api,r-web r-web Shop" {
		t.Errorf("shop is %s after the yes", s)
	}
}

func TestUndoLine(t *testing.T) {
	at := time.Date(2027, 1, 1, 14, 5, 0, 0, time.UTC)
	got := command.UndoLine(&pageapi.Undo{UndoID: "u-0123456789ab", ExpiresAt: at}, at.Add(-10*time.Minute))
	if got != "undo: code-foundry undo run u-0123456789ab (until 14:05)" {
		t.Errorf("%q", got)
	}
	if command.UndoLine(nil, at) != "" {
		t.Error("a line for no undo")
	}
}

// undo.run declares what each way back changes, so that a page reads it when the undo resolves.
func TestUndoRunDeclaresWhatItsWaysBackChange(t *testing.T) {
	reg := newFixture(t).reg
	run, _ := reg.Get("undo.run")
	for _, l := range reg.Declared() {
		if l.Undo == nil || l.Page == nil {
			continue
		}
		for _, c := range l.Page.Changes {
			if !slices.Contains(run.Page.Changes, c) {
				t.Errorf("%s changes %s, which undo.run does not declare", l.Name, c)
			}
		}
	}
}

// connectCode is the page error code of err, "" for none.
func connectCode(err error) pageapi.ErrorCode {
	var coded *pageapi.Error
	if errors.As(err, &coded) {
		return coded.Code
	}
	return ""
}
