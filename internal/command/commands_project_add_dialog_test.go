package command_test

import (
	"context"
	"errors"
	"maps"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pageClick is a page's act that the user's click started.
var pageClick = command.Context{Origin: command.OriginPage, AfterClick: true, ActiveThreadID: "s1"}

// frontWindows are the open windows, the one in front first; Close makes them none.
type frontWindows struct {
	mu   sync.Mutex
	open []string
}

func (w *frontWindows) Front() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.open
}

func (w *frontWindows) close() {
	w.mu.Lock()
	w.open = nil
	w.mu.Unlock()
}

// addProjectWindow is the window in front: what it does with the Add Project dialog that a
// ShowView names (do, nil: nothing, as a user who is still at it). shown has the ShowView's params.
type addProjectWindow struct {
	do    func(id, window string)
	shown chan map[string]string
}

func (w addProjectWindow) Emit(i *v1.UiIntent) int {
	if v := i.GetShowView(); v.GetName() == command.ViewProjectAdd {
		w.shown <- maps.Clone(v.GetParams())
		if w.do != nil {
			go w.do(v.GetParams()["id"], v.GetParams()["window"])
		}
	}
	return 1
}

func (addProjectWindow) Windows() int { return 1 }

type addDialogEnv struct {
	reg     *command.Registry
	dialogs *windowdialog.Dialogs[command.AddedProject]
	windows *frontWindows
	shown   chan map[string]string
}

// addDialogEnv is project.add over one window in front, which answers the dialog with ans (nil:
// it does not), and which waits at most wait.
func newAddDialogEnv(t *testing.T, wait time.Duration, ans *windowdialog.Answer[command.AddedProject]) addDialogEnv {
	t.Helper()
	env := addDialogEnv{reg: newRegistry(), windows: &frontWindows{open: []string{"w1"}}, shown: make(chan map[string]string, 4)}
	env.dialogs = windowdialog.New[command.AddedProject](env.windows, wait, command.AddProjectDialogWords)
	window := addProjectWindow{shown: env.shown}
	if ans != nil {
		window.do = func(id, w string) { _ = env.dialogs.Answered(id, w, *ans) }
	}
	dialog := command.AddProjectDialog{
		Emitter:    window,
		Waits:      env.dialogs,
		Projects:   &commandtest.Project{Projects: []*v1.Project{{Id: "r7", Name: "shop", Path: "/Users/me/shop", Git: true}}},
		Workspaces: listWorkspaces{ws: []*v1.Workspace{{Id: "w-000000000001", Name: "store"}}},
	}
	if err := command.RegisterProjectAdd(env.reg, &commandtest.Project{}, nil, dialog); err != nil {
		t.Fatal(err)
	}
	return env
}

// A page's project.add from a click waits for the user in the Add Project dialog, and answers
// with what they did there: exactly one of the project, the workspace, or cancelled.
func TestProjectAddFromAClickWaitsForTheDialog(t *testing.T) {
	tests := []struct {
		name   string
		answer windowdialog.Answer[command.AddedProject]
		want   func(pageapi.ProjectAdded) bool
	}{
		{name: "a project", answer: windowdialog.Answer[command.AddedProject]{Value: command.AddedProject{Project: "r7"}},
			want: func(p pageapi.ProjectAdded) bool {
				return p.ProjectSummary != nil && p.ID == "r7" && p.Name == "shop" && p.Workspace == nil && !p.Cancelled
			}},
		{name: "a workspace", answer: windowdialog.Answer[command.AddedProject]{Value: command.AddedProject{Workspace: "w-000000000001"}},
			want: func(p pageapi.ProjectAdded) bool {
				return p.ProjectSummary == nil && p.Workspace != nil && p.Workspace.ID == "w-000000000001" && !p.Cancelled
			}},
		{name: "cancelled", answer: windowdialog.Answer[command.AddedProject]{Cancelled: true},
			want: func(p pageapi.ProjectAdded) bool { return p.ProjectSummary == nil && p.Workspace == nil && p.Cancelled }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := newAddDialogEnv(t, time.Minute, &tt.answer)
			res, err := env.reg.Invoke(t.Context(), pageClick, "project.add", map[string]string{"from": "github"})
			if err != nil {
				t.Fatal(err)
			}
			got, ok := res.JSON.(pageapi.ProjectAdded)
			if !ok || !tt.want(got) {
				t.Fatalf("result = %#v", res.JSON)
			}
			params := <-env.shown
			if params["tab"] != "github" || params["window"] != "w1" || params["id"] == "" {
				t.Errorf("ShowView params = %v, want the github tab in w1 with an id", params)
			}
		})
	}
}

// The wait ends with the page's error code for each way that it ends without an answer.
func TestProjectAddDialogEndings(t *testing.T) {
	code := func(err error) pageapi.ErrorCode {
		var pe *pageapi.Error
		if errors.As(err, &pe) {
			return pe.Code
		}
		return ""
	}
	t.Run("nobody answers in time: running, the dialog goes on", func(t *testing.T) {
		env := newAddDialogEnv(t, 50*time.Millisecond, nil)
		_, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil)
		if code(err) != pageapi.Running || !strings.Contains(err.Error(), "project.list shows the project") {
			t.Fatalf("err = %v, want running", err)
		}
	})
	t.Run("the window goes: unavailable", func(t *testing.T) {
		env := newAddDialogEnv(t, time.Minute, nil)
		go func() {
			<-env.shown
			env.windows.close()
			env.dialogs.Prune()
		}()
		_, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil)
		if code(err) != pageapi.Unavailable || !errors.Is(err, windowdialog.ErrGone) {
			t.Fatalf("err = %v, want unavailable", err)
		}
	})
	t.Run("no window is open: unavailable", func(t *testing.T) {
		env := newAddDialogEnv(t, time.Minute, nil)
		env.windows.close()
		_, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil)
		if code(err) != pageapi.Unavailable || !errors.Is(err, windowdialog.ErrNoWindow) {
			t.Fatalf("err = %v, want unavailable", err)
		}
	})
	t.Run("the window shows one already: too many", func(t *testing.T) {
		env := newAddDialogEnv(t, time.Minute, nil)
		first, stop := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() {
			_, err := env.reg.Invoke(first, pageClick, "project.add", nil)
			done <- err
		}()
		<-env.shown
		_, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil)
		if code(err) != pageapi.TooMany {
			t.Fatalf("err = %v, want too-many", err)
		}
		// The page that stops waiting leaves the dialog where it is: still busy.
		stop()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatalf("the first call: err = %v, want its cancel", err)
		}
		if _, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil); code(err) != pageapi.TooMany {
			t.Fatalf("after the first stopped waiting: err = %v, want too-many", err)
		}
	})
}

// A page or a plugin without the user's click opens no dialog: it is refused. The CLI, a thread
// and a folder or a repository are as they were (TestProjectAddOpensTheDialog).
func TestProjectAddWithoutAClick(t *testing.T) {
	for _, tt := range []struct {
		name string
		ctx  command.Context
	}{
		{name: "a page", ctx: command.Context{Origin: command.OriginPage, ActiveThreadID: "s1"}},
		{name: "a plugin's process", ctx: command.Context{Origin: command.OriginPlugin}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			env := newAddDialogEnv(t, time.Minute, nil)
			_, err := env.reg.Invoke(t.Context(), tt.ctx, "project.add", nil)
			var pe *pageapi.Error
			if !errors.As(err, &pe) || pe.Code != pageapi.Gesture {
				t.Fatalf("err = %v, want the gesture refusal", err)
			}
			if len(env.shown) != 0 {
				t.Fatal("a dialog was shown")
			}
		})
	}
	t.Run("an agent that says it is a page and clicked", func(t *testing.T) {
		env := newAddDialogEnv(t, time.Minute, nil)
		res, err := env.reg.Invoke(t.Context(), pageClick.ByAgent("s1"), "project.add", nil)
		if err != nil || res.Message != "windows=1" {
			t.Fatalf("res = %+v, err = %v, want what a thread's CLI gets", res, err)
		}
		if params := <-env.shown; params["id"] != "" {
			t.Fatalf("ShowView params = %v, want the dialog that nobody waits for", params)
		}
	})
}

// --from names the dialog's tab, and only without a folder or a repository.
func TestProjectAddFrom(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	reg := newRegistry()
	if err := command.RegisterProjectAdd(reg, &commandtest.Project{}, nil, command.AddProjectDialog{Emitter: emit}); err != nil {
		t.Fatal(err)
	}
	for from, tab := range command.AddProjectTabs {
		if _, err := reg.Invoke(t.Context(), command.Context{}, "project.add", map[string]string{"from": from}); err != nil {
			t.Fatal(err)
		}
		got := emit.Intents()
		if v := got[len(got)-1].GetShowView(); v.GetName() != command.ViewProjectAdd || v.GetParams()["tab"] != tab {
			t.Errorf("--from %s: ShowView %v, want the %s tab", from, v, tab)
		}
	}
	for _, args := range []map[string]string{{"from": "new", "path": "/Users/me/app"}, {"from": "github", "repo": "o/r"}} {
		if _, err := reg.Invoke(t.Context(), command.Context{}, "project.add", args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%v: err = %v, want ErrInvalidArgs", args, err)
		}
	}
}

// project.added is the window's answer: only to a dialog that waits, and with the id of what was added.
func TestProjectAdded(t *testing.T) {
	env := newAddDialogEnv(t, time.Minute, nil)
	window := command.Context{Window: true, ActiveView: "projects"}
	_, err := env.reg.Invoke(t.Context(), window, "project.added", map[string]string{"dialog": "nope", "window": "w1", "answer": "cancelled"})
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !errors.Is(err, windowdialog.ErrNotAsked) {
		t.Fatalf("an answer that nothing waits for: err = %v", err)
	}
	_, err = env.reg.Invoke(t.Context(), window, "project.added", map[string]string{"dialog": "nope", "window": "w1", "answer": "project"})
	if !errors.Is(err, command.ErrInvalidArgs) {
		t.Fatalf("a project without its id: err = %v", err)
	}
	if _, err := env.reg.Invoke(t.Context(), command.Context{}, "project.added", map[string]string{"dialog": "d", "window": "w1", "answer": "cancelled"}); err == nil {
		t.Fatal("the CLI answered a window's dialog")
	}
}
