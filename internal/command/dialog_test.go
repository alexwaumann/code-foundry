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

var (
	// pageClick is a page's act that the user's click started.
	pageClick = command.Context{Origin: command.OriginPage, AfterClick: true, ActiveThreadID: "s1"}
	// ownTerminal is the CLI in the user's own terminal.
	ownTerminal = command.Context{Origin: command.OriginCLI}
	// theWindow is the app's window, as its dialogs call.
	theWindow = command.Context{Window: true, ActiveView: "projects"}
)

// frontWindows are the open windows, the one in front first; close makes them none.
type frontWindows struct {
	mu   sync.Mutex
	open []string
}

func (w *frontWindows) Front() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.open
}

func (w *frontWindows) Kept() []string { return w.Front() }

func (w *frontWindows) close() {
	w.mu.Lock()
	w.open = nil
	w.mu.Unlock()
}

// dialogWindow is the window in front: what it does with a dialog that a ShowView names (do, nil:
// nothing, as a user who is still at it). shown has each ShowView, by name and params.
type dialogWindow struct {
	do    func(view string, params map[string]string)
	shown chan shownView
}

type shownView struct {
	name   string
	params map[string]string
}

func (w dialogWindow) Emit(i *v1.UiIntent) int {
	if v := i.GetShowView(); v != nil {
		w.shown <- shownView{v.GetName(), maps.Clone(v.GetParams())}
		if w.do != nil && v.GetParams()["id"] != "" {
			go w.do(v.GetName(), maps.Clone(v.GetParams()))
		}
	}
	return 1
}

func (dialogWindow) Windows() int { return 1 }

type dialogEnv struct {
	reg        *command.Registry
	dialogs    *windowdialog.Dialogs[command.DialogAnswer]
	windows    *frontWindows
	shown      chan shownView
	workspaces *createWorkspaces
	emitter    command.Emitter
}

// createWorkspaces makes the workspace that workspace.new asks for, unless refuse.
type createWorkspaces struct {
	listWorkspaces
	refuse error
}

func (c *createWorkspaces) Create(_ context.Context, p command.CreateWorkspaceParams) (*v1.Workspace, error) {
	if c.refuse != nil {
		return nil, c.refuse
	}
	return &v1.Workspace{Id: "w-000000000009", Name: p.Name}, nil
}

// newDialogEnv is project.add, workspace.new and dialog.answered over one window in front, which
// does do with each dialog that a caller waits for, and which waits at most wait.
func newDialogEnv(t *testing.T, do func(env dialogEnv, view string, params map[string]string)) dialogEnv {
	t.Helper()
	env := dialogEnv{reg: newRegistry(), windows: &frontWindows{open: []string{"w1"}}, shown: make(chan shownView, 8), workspaces: &createWorkspaces{}}
	env.dialogs = windowdialog.New[command.DialogAnswer](env.windows, command.DialogWords)
	window := dialogWindow{shown: env.shown}
	if do != nil {
		window.do = func(view string, params map[string]string) { do(env, view, params) }
	}
	env.emitter = window
	env.reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: env.dialogs})
	dialog := command.AddProjectDialog{
		Projects:   &commandtest.Project{Projects: []*v1.Project{{Id: "r7", Name: "shop", Path: "/Users/me/shop", Git: true}}},
		Workspaces: listWorkspaces{ws: []*v1.Workspace{{Id: "w-000000000001", Name: "store"}}},
	}
	if err := errors.Join(
		command.RegisterProjectAdd(env.reg, &commandtest.Project{}, nil, dialog),
		command.RegisterWorkspace(env.reg, env.workspaces, nil),
		command.RegisterDialogAnswers(env.reg),
	); err != nil {
		t.Fatal(err)
	}
	return env
}

// answer is the window's dialog.answered.
func (env dialogEnv) answer(params map[string]string, answer, value string) error {
	_, err := env.reg.Invoke(context.Background(), theWindow, "dialog.answered",
		map[string]string{"dialog": params["id"], "window": params["window"], "answer": answer, "value": value})
	return err
}

func errCode(err error) pageapi.ErrorCode {
	var pe *pageapi.Error
	if errors.As(err, &pe) {
		return pe.Code
	}
	return ""
}

// A caller that waits gets what the user did in the dialog: what the window says it made there,
// or the action's own result when the dialog ends with a run of its command; and declined when
// the user closed it.
func TestAskAnswersWithWhatTheUserDid(t *testing.T) {
	tests := []struct {
		name, cmd string
		args      map[string]string
		do        func(env dialogEnv, view string, params map[string]string)
		want      func(t *testing.T, res command.Result, err error)
	}{
		{name: "a project added", cmd: "project.add", args: map[string]string{"from": "github"},
			do: func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "done", "project:r7") },
			want: func(t *testing.T, res command.Result, err error) {
				got, ok := res.JSON.(pageapi.ProjectAdded)
				if err != nil || !ok || got.ProjectSummary == nil || got.ID != "r7" || got.Workspace != nil {
					t.Fatalf("res = %#v, err = %v, want the project", res.JSON, err)
				}
			}},
		// The clone is the user's click on the GitHub tab, which shows the repository looked up.
		{name: "a repository cloned", cmd: "project.add", args: map[string]string{"repo": "o/r"},
			do: func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "done", "project:r7") },
			want: func(t *testing.T, res command.Result, err error) {
				if got, ok := res.JSON.(pageapi.ProjectAdded); err != nil || !ok || got.ID != "r7" {
					t.Fatalf("res = %#v, err = %v, want the project", res.JSON, err)
				}
			}},
		{name: "a workspace added", cmd: "project.add",
			do: func(env dialogEnv, _ string, p map[string]string) {
				_ = env.answer(p, "done", "workspace:w-000000000001")
			},
			want: func(t *testing.T, res command.Result, err error) {
				got, ok := res.JSON.(pageapi.ProjectAdded)
				if err != nil || !ok || got.ProjectSummary != nil || got.Workspace == nil || got.Workspace.ID != "w-000000000001" {
					t.Fatalf("res = %#v, err = %v, want the workspace", res.JSON, err)
				}
			}},
		{name: "a workspace saved by the dialog's own run", cmd: "workspace.new", args: map[string]string{"name": "shop"},
			do: func(env dialogEnv, _ string, p map[string]string) {
				// The dialog's first save fails in place; the caller goes on waiting for the next.
				env.workspaces.refuse = connect.NewError(connect.CodeAlreadyExists, errors.New("a workspace is called shop"))
				args := map[string]string{"name": p["name"], "projects": "r7", "dialog": p["id"], "window": p["window"]}
				if _, err := env.reg.Invoke(context.Background(), theWindow, "workspace.new", args); err == nil {
					panic("the refused save ran")
				}
				env.workspaces.refuse = nil
				args["name"] = "shop 2"
				if _, err := env.reg.Invoke(context.Background(), theWindow, "workspace.new", args); err != nil {
					panic(err)
				}
			},
			want: func(t *testing.T, res command.Result, err error) {
				got, ok := res.JSON.(pageapi.WorkspaceSummary)
				if err != nil || !ok || got.Name != "shop 2" {
					t.Fatalf("res = %#v, err = %v, want the saved workspace", res.JSON, err)
				}
			}},
		{name: "closed", cmd: "workspace.new",
			do: func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "declined", "") },
			want: func(t *testing.T, _ command.Result, err error) {
				if errCode(err) != pageapi.Declined || !strings.Contains(err.Error(), "the New Workspace dialog") {
					t.Fatalf("err = %v, want declined", err)
				}
			}},
		// A window that could not show it declines with why: that is no act of the user's.
		{name: "not shown", cmd: "workspace.new",
			do: func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "declined", "no room") },
			want: func(t *testing.T, _ command.Result, err error) {
				if errCode(err) != pageapi.Unavailable || !strings.Contains(err.Error(), "could not show the New Workspace dialog: no room") {
					t.Fatalf("err = %v, want unavailable with the window's reason", err)
				}
			}},
		// What it asked about went while it showed (the command line removed it): it closed with
		// nothing left to ask. It did show, so not "could not show", and the user said nothing:
		// cancelled, which pages keep quiet about, in the window's words alone.
		{name: "its subject gone", cmd: "workspace.new",
			do: func(env dialogEnv, _ string, p map[string]string) {
				if err := env.answer(p, "gone", " "); err == nil {
					panic("gone without what went was taken")
				}
				_ = env.answer(p, "gone", "the project was removed while its dialog was open")
			},
			want: func(t *testing.T, _ command.Result, err error) {
				if errCode(err) != pageapi.Cancelled || err.Error() != "the project was removed while its dialog was open" {
					t.Fatalf("err = %v, want cancelled with the window's reason alone", err)
				}
			}},
	}
	for _, tt := range tests {
		for who, ctx := range map[string]command.Context{"a page's click": pageClick, "the user's own terminal": ownTerminal} {
			t.Run(tt.name+" for "+who, func(t *testing.T) {
				env := newDialogEnv(t, tt.do)
				res, err := env.reg.Invoke(t.Context(), ctx, tt.cmd, tt.args, command.Ask())
				tt.want(t, res, err)
				shown := <-env.shown
				if shown.params["window"] != "w1" || shown.params["id"] == "" {
					t.Errorf("ShowView = %v, want it in w1 with an id", shown)
				}
				for k, v := range tt.args {
					if tt.cmd == "workspace.new" && shown.params[k] != v {
						t.Errorf("ShowView = %v, want %s filled in", shown, k)
					}
				}
				if tt.cmd == "project.add" && (tt.args["from"] == "github" || tt.args["repo"] != "") && shown.params["tab"] != "github" {
					t.Errorf("ShowView = %v, want the github tab", shown)
				}
				if tt.cmd == "project.add" && shown.params["repo"] != tt.args["repo"] {
					t.Errorf("ShowView = %v, want the repository %q filled in", shown, tt.args["repo"])
				}
			})
		}
	}
}

// The wait ends with the page's error code for each way that it ends without an answer.
func TestAskEndings(t *testing.T) {
	t.Run("the user takes their time: the caller waits for their answer", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		done := make(chan error, 1)
		go func() {
			_, err := env.reg.Invoke(t.Context(), pageClick, "workspace.new", nil, command.Ask())
			done <- err
		}()
		shown := <-env.shown
		select {
		case err := <-done:
			t.Fatalf("the call ended before the user answered: %v", err)
		case <-time.After(100 * time.Millisecond):
		}
		args := map[string]string{"name": "late", "projects": "r7", "dialog": shown.params["id"], "window": "w1"}
		if _, err := env.reg.Invoke(t.Context(), theWindow, "workspace.new", args); err != nil {
			t.Fatalf("the late save: %v", err)
		}
		if err := <-done; err != nil {
			t.Fatalf("the caller of the late save: %v", err)
		}
	})
	t.Run("work started in it outlasts its time: running", func(t *testing.T) {
		env := newDialogEnv(t, func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "started", "") })
		env.reg.SetDialogs(command.AppDialogs{Emitter: env.emitter, Waits: env.dialogs, Work: 50 * time.Millisecond})
		_, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil, command.Ask())
		if errCode(err) != pageapi.Running || !strings.Contains(err.Error(), "project.list shows it") {
			t.Fatalf("err = %v, want running", err)
		}
	})
	t.Run("the page goes: the dialog closes, and the window says why", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		gone := make(chan struct{})
		ctx := command.WithDialogCaller(t.Context(), command.DialogCaller{Name: `Page "plan.html"`, Page: "plan.html", Gone: gone})
		done := make(chan error, 1)
		go func() {
			_, err := env.reg.Invoke(ctx, pageClick, "workspace.new", nil, command.Ask())
			done <- err
		}()
		shown := <-env.shown
		close(gone)
		if err := <-done; errCode(err) != pageapi.Unavailable {
			t.Fatalf("err = %v, want unavailable", err)
		}
		closed := <-env.shown
		if closed.name != command.ViewDialogClose || closed.params["id"] != shown.params["id"] || closed.params["said"] != "plan.html closed, so its question closed." {
			t.Fatalf("ShowView %v, want the dialog closed with why", closed)
		}
		if _, _, open := env.dialogs.Of(shown.params["id"]); open {
			t.Error("the window's place is still taken")
		}
	})
	t.Run("the window goes: unavailable", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		ids := make(chan string, 1)
		go func() {
			ids <- (<-env.shown).params["id"]
			env.windows.close()
			env.dialogs.Prune()
		}()
		_, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil, command.Ask())
		if errCode(err) != pageapi.Unavailable {
			t.Fatalf("err = %v, want unavailable", err)
		}
		// A window that comes back after all closes the dialog, and says why.
		closed := <-env.shown
		if closed.name != command.ViewDialogClose || closed.params["id"] != <-ids || closed.params["window"] != "w1" ||
			closed.params["said"] != "The Add Project dialog closed while this window was away." {
			t.Fatalf("ShowView %v, want the dialog closed with why", closed)
		}
	})
	t.Run("no window is open: unavailable", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		env.windows.close()
		_, err := env.reg.Invoke(t.Context(), ownTerminal, "project.add", nil, command.Ask())
		if errCode(err) != pageapi.Unavailable || !strings.Contains(err.Error(), "no app window is open to show the Add Project dialog") {
			t.Fatalf("err = %v, want unavailable", err)
		}
	})
	t.Run("the window shows one already: too many", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		first, stop := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() {
			_, err := env.reg.Invoke(first, pageClick, "project.add", nil, command.Ask())
			done <- err
		}()
		<-env.shown
		_, err := env.reg.Invoke(t.Context(), pageClick, "workspace.new", nil, command.Ask())
		if errCode(err) != pageapi.TooMany {
			t.Fatalf("err = %v, want too-many", err)
		}
		// The page that stops waiting closes its dialog, without a word: the window gave it up
		// itself. The window's place is free again.
		stop()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatalf("the first call: err = %v, want its cancel", err)
		}
		if closed := <-env.shown; closed.name != command.ViewDialogClose || closed.params["said"] != "" {
			t.Fatalf("ShowView %v, want the dialog closed quietly", closed)
		}
		go func() { _, _ = env.reg.Invoke(t.Context(), pageClick, "project.add", nil, command.Ask()) }()
		if shown := <-env.shown; shown.name != command.ViewProjectAdd {
			t.Fatalf("after the first stopped waiting: %v, want the dialog shown", shown)
		}
	})
}

// The user's own terminal that gives up (Ctrl-C) closes its dialog without a word, unless its work
// has started there, as a page's call does (TestAskEndings).
func TestAskFromTheTerminalClosesItsDialog(t *testing.T) {
	for _, started := range []bool{false, true} {
		env := newDialogEnv(t, nil)
		ctx, stop := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() {
			_, err := env.reg.Invoke(ctx, ownTerminal, "project.add", nil, command.Ask())
			done <- err
		}()
		shown := <-env.shown
		if started {
			if err := env.answer(shown.params, "started", ""); err != nil {
				t.Fatal(err)
			}
		}
		stop()
		<-done
		var closed []shownView
		for len(env.shown) > 0 {
			closed = append(closed, <-env.shown)
		}
		switch {
		case !started && (len(closed) != 1 || closed[0].name != command.ViewDialogClose || closed[0].params["id"] != shown.params["id"] || closed[0].params["window"] != "w1" || closed[0].params["said"] != ""):
			t.Fatalf("nothing started: ShowViews %v, want the dialog closed", closed)
		case started && len(closed) != 0:
			t.Fatalf("its clone runs: ShowViews %v, want the dialog left to it", closed)
		}
	}
}

// Who may ask: the window and a thread open the dialog and go on, a thread only the dialogs that
// it could open before; a page and a plugin's view only from a click. ask with yes, or on a
// command without a dialog, is refused.
func TestWhoMayAsk(t *testing.T) {
	env := newDialogEnv(t, nil)
	res, err := env.reg.Invoke(t.Context(), theWindow, "workspace.new", map[string]string{"name": "shop"}, command.Ask())
	if shown := <-env.shown; err != nil || shown.name != command.ViewWorkspaceNew || shown.params["id"] != "" || shown.params["name"] != "shop" {
		t.Fatalf("the window: %+v, %v, %v: want the dialog opened for it, which nobody waits for", res, err, shown)
	}
	thread := command.Context{}.ByAgent("s1")
	refused := []struct {
		name string
		ctx  command.Context
		cmd  string
		opts []command.InvokeOption
		code pageapi.ErrorCode
		is   error
	}{
		{name: "a thread's workspace.new", ctx: thread, cmd: "workspace.new", code: pageapi.NotApplicable},
		{name: "a thread that says it is a page and clicked", ctx: pageClick.ByAgent("s1"), cmd: "workspace.new", code: pageapi.NotApplicable},
		{name: "a page without a click", ctx: command.Context{Origin: command.OriginPage}, cmd: "project.add", code: pageapi.Gesture},
		{name: "a plugin's process", ctx: command.Context{Origin: command.OriginPlugin}, cmd: "project.add", code: pageapi.Gesture},
		{name: "a caller that does not say who it is", ctx: command.Context{Origin: command.OriginUnknown}, cmd: "project.add", code: pageapi.NotApplicable},
		{name: "ask with yes", ctx: ownTerminal, cmd: "project.add", opts: []command.InvokeOption{command.Yes("me")}, is: command.ErrInvalidArgs},
		{name: "a command without a dialog", ctx: ownTerminal, cmd: "workspace.list", is: command.ErrInvalidArgs},
	}
	for _, tt := range refused {
		t.Run(tt.name, func(t *testing.T) {
			_, err := env.reg.Invoke(t.Context(), tt.ctx, tt.cmd, nil, append(tt.opts, command.Ask())...)
			if tt.code != "" && errCode(err) != tt.code || tt.is != nil && !errors.Is(err, tt.is) || err == nil {
				t.Fatalf("err = %v, want %s%v", err, tt.code, tt.is)
			}
			if len(env.shown) != 0 {
				t.Fatalf("a dialog was shown: %v", <-env.shown)
			}
		})
	}
}

// Without ask nothing opens: what is left out is the error it always was, which says to pass ask.
func TestWithoutAskNothingOpens(t *testing.T) {
	env := newDialogEnv(t, nil)
	for _, ctx := range []command.Context{theWindow, pageClick, ownTerminal} {
		for cmd, want := range map[string]string{"project.add": "pass ask for the Add Project dialog", "workspace.new": "pass ask for the New Workspace dialog"} {
			if _, err := env.reg.Invoke(t.Context(), ctx, cmd, nil); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), want) {
				t.Errorf("%s: err = %v, want %q", cmd, err, want)
			}
		}
		if _, err := env.reg.Invoke(t.Context(), ctx, "project.add", map[string]string{"from": "new"}); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("--from without ask: err = %v", err)
		}
	}
	if len(env.shown) != 0 {
		t.Fatalf("a dialog was shown: %v", <-env.shown)
	}
}

// The arguments of a dialog's own run, and dialog.answered, count only with the window's own
// credential, and only for a dialog of that command that is open in that window.
func TestOnlyTheWindowAnswersItsDialog(t *testing.T) {
	env := newDialogEnv(t, nil)
	go func() { _, _ = env.reg.Invoke(t.Context(), ownTerminal, "workspace.new", nil, command.Ask()) }()
	open := (<-env.shown).params
	run := map[string]string{"name": "shop", "projects": "r7", "dialog": open["id"], "window": "w1"}
	for who, ctx := range map[string]command.Context{
		"a thread":           command.Context{}.ByAgent("s1"),
		"a page":             pageClick,
		"a plugin":           {Origin: command.OriginPlugin, AfterClick: true},
		"the CLI":            ownTerminal,
		"a window's own CLI": {Window: true},
	} {
		if _, err := env.reg.Invoke(t.Context(), ctx, "workspace.new", run); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%s's run from the dialog: err = %v, want it refused", who, err)
		}
		if _, err := env.reg.Invoke(t.Context(), ctx, "dialog.answered", map[string]string{"dialog": open["id"], "window": "w1", "answer": "declined"}); err == nil {
			t.Errorf("%s answered the window's dialog", who)
		}
	}
	if _, err := env.reg.Invoke(t.Context(), theWindow, "workspace.new", map[string]string{"name": "shop", "projects": "r7", "dialog": open["id"], "window": "w2"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("another window: err = %v, want it refused", err)
	}
	// Another command's dialog is not this one's.
	if _, err := env.reg.Invoke(t.Context(), theWindow, "project.add", map[string]string{"path": "/Users/me/x", "dialog": open["id"], "window": "w1"}); err == nil {
		t.Error("project.add answered workspace.new's dialog")
	}
	if err := env.answer(map[string]string{"id": open["id"], "window": "w1"}, "done", "project:r7"); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("a value for a dialog that ends with its own run: err = %v", err)
	}
	if err := env.answer(map[string]string{"id": "nope", "window": "w1"}, "declined", ""); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("an answer that nothing waits for: err = %v", err)
	}
}

// The window's save from a dialog whose wait the daemon no longer knows runs as any run of the
// window's would, and answers nobody: refusing it would fail every retry and lose what the user
// typed there.
func TestADialogWhoseWaitIsGoneStillSaves(t *testing.T) {
	save := func(env dialogEnv, open map[string]string) {
		t.Helper()
		res, err := env.reg.Invoke(t.Context(), theWindow, "workspace.new",
			map[string]string{"name": "shop", "projects": "r7", "dialog": open["id"], "window": open["window"]})
		if got, ok := res.JSON.(pageapi.WorkspaceSummary); err != nil || !ok || got.Name != "shop" {
			t.Fatalf("res = %#v, err = %v, want the workspace", res.JSON, err)
		}
	}
	t.Run("after a restart", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		go func() { _, _ = env.reg.Invoke(t.Context(), ownTerminal, "workspace.new", nil, command.Ask()) }()
		open := (<-env.shown).params
		save(newDialogEnv(t, nil), open)
	})
	t.Run("after the window's dialogs were pruned", func(t *testing.T) {
		env := newDialogEnv(t, nil)
		ended := make(chan error, 1)
		go func() {
			_, err := env.reg.Invoke(t.Context(), ownTerminal, "workspace.new", nil, command.Ask())
			ended <- err
		}()
		open := (<-env.shown).params
		// The window was away for longer than its grace: its dialogs ended, and one that it still
		// shows (the close came too late) saves as an ordinary run.
		env.windows.close()
		env.dialogs.Prune()
		if err := <-ended; errCode(err) != pageapi.Unavailable {
			t.Fatalf("the caller: err = %v, want the window gone", err)
		}
		if v := <-env.shown; v.name != command.ViewDialogClose {
			t.Fatalf("ShowView %v, want the dialog closed", v)
		}
		env.windows.mu.Lock()
		env.windows.open = []string{"w1"}
		env.windows.mu.Unlock()
		save(env, open)
		// What the dialog says when it ends still answers nobody, quietly.
		if err := env.answer(open, "declined", ""); connect.CodeOf(err) != connect.CodeFailedPrecondition {
			t.Errorf("an answer that nothing waits for: err = %v", err)
		}
	})
}

// A thread's ask waits only for the window to say that it showed the dialog, or that the user has
// it open already, which it leaves as it is. A window that does not say is unavailable, and the
// dialog is not closed: the user may be at it by now, and its save runs as an ordinary run.
func TestAThreadsAskIsAcknowledged(t *testing.T) {
	thread := command.Context{}.ByAgent("s1")
	for _, tt := range []struct {
		name, answer, value string
		want                func(t *testing.T, res command.Result, err error)
	}{
		{name: "shown", answer: "shown", want: func(t *testing.T, res command.Result, err error) {
			if err != nil || !strings.Contains(res.Message, "opened the Add Project dialog in the app") {
				t.Fatalf("%+v, %v: want it opened", res, err)
			}
		}},
		{name: "open already", answer: "busy", want: func(t *testing.T, _ command.Result, err error) {
			if errCode(err) != pageapi.TooMany || !strings.Contains(err.Error(), "the user has the Add Project dialog open already") {
				t.Fatalf("err = %v, want too-many", err)
			}
		}},
		{name: "not shown", answer: "declined", value: "no room", want: func(t *testing.T, _ command.Result, err error) {
			if errCode(err) != pageapi.Unavailable || !strings.Contains(err.Error(), "could not show the Add Project dialog: no room") {
				t.Fatalf("err = %v, want unavailable with the window's reason", err)
			}
		}},
		{name: "its subject gone", answer: "gone", value: "the project was removed while its dialog was open", want: func(t *testing.T, _ command.Result, err error) {
			if errCode(err) != pageapi.Cancelled || err.Error() != "the project was removed while its dialog was open" {
				t.Fatalf("err = %v, want cancelled with the window's reason alone", err)
			}
		}},
		{name: "no answer", want: func(t *testing.T, _ command.Result, err error) {
			if errCode(err) != pageapi.Unavailable || !strings.Contains(err.Error(), "may still open there") {
				t.Fatalf("err = %v, want unavailable", err)
			}
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			env := newDialogEnv(t, func(env dialogEnv, _ string, p map[string]string) {
				if tt.answer != "" && p["ack"] == "true" {
					_ = env.answer(p, tt.answer, tt.value)
				}
			})
			env.reg.SetDialogs(command.AppDialogs{Emitter: env.emitter, Waits: env.dialogs, AckWait: 50 * time.Millisecond})
			res, err := env.reg.Invoke(t.Context(), thread, "project.add", map[string]string{"from": "github"}, command.Ask())
			tt.want(t, res, err)
			shown := <-env.shown
			if shown.params["ack"] != "true" || shown.params["tab"] != "github" {
				t.Fatalf("ShowView = %v, want the dialog on its tab, to acknowledge", shown)
			}
			select {
			case v := <-env.shown:
				t.Fatalf("ShowView %v after the ask: the dialog stays as it is", v)
			default:
			}
			// Nothing waits for it now: the next ask finds the window free, and what the dialog
			// says or saves later answers nobody.
			if _, _, open := env.dialogs.Of(shown.params["id"]); open {
				t.Fatal("the daemon still waits for the dialog")
			}
		})
	}
}

// A call with ask that gives what its dialog has no field for is refused, before anything opens:
// the dialog would lose it without a word.
func TestAskRefusesWhatTheDialogDoesNotAsk(t *testing.T) {
	env := newDialogEnv(t, nil)
	for _, tt := range []struct {
		cmd  string
		args map[string]string
	}{
		{"workspace.new", map[string]string{"name": "shop", "root": "/Users/me/shop"}},
		{"workspace.new", map[string]string{"name": "shop", "primary": "web"}},
		{"project.add", map[string]string{"path": "/Users/me/web"}},
		// The GitHub tab shows a repository; the Local folder tab has no field for one.
		{"project.add", map[string]string{"repo": "o/r", "from": "folder"}},
		{"project.add", map[string]string{"repo": "git@github.com:o/r.git"}},
	} {
		if _, err := env.reg.Invoke(t.Context(), pageClick, tt.cmd, tt.args, command.Ask()); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%s %v: err = %v, want it refused", tt.cmd, tt.args, err)
		}
	}
	select {
	case v := <-env.shown:
		t.Fatalf("ShowView %v for a refused ask", v)
	default:
	}
}

// A caller that waits hears too-many when the window shows that dialog already, for the user.
func TestAskWhileTheUserHasTheDialogOpen(t *testing.T) {
	env := newDialogEnv(t, func(env dialogEnv, _ string, p map[string]string) { _ = env.answer(p, "busy", "") })
	_, err := env.reg.Invoke(t.Context(), pageClick, "workspace.new", nil, command.Ask())
	if errCode(err) != pageapi.TooMany {
		t.Fatalf("err = %v, want too-many", err)
	}
}
