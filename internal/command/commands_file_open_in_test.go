package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// newFileOpenInRegistry has two workspaces: shop (w-1, its own folder) and mono (w-2, rooted).
func newFileOpenInRegistry(t *testing.T) (*command.Registry, *commandtest.GitOps, *[]string) {
	t.Helper()
	fake := workspacetest.New(bus.New())
	ctx := context.Background()
	if _, err := fake.Create(ctx, workspace.CreateOptions{Name: "shop", Members: []string{"web"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := fake.Create(ctx, workspace.CreateOptions{Name: "mono", RootPath: "/Users/me/mono"}); err != nil {
		t.Fatal(err)
	}
	be := &commandtest.GitOps{}
	var revealed []string
	reg := newRegistry()
	if err := command.RegisterFileOpenIn(reg, command.FileOpenInDeps{Desktop: be, Workspace: api.NewWorkspace(fake), Reveal: func(_ context.Context, p string) error {
		revealed = append(revealed, p)
		return nil
	}}); err != nil {
		t.Fatal(err)
	}
	return reg, be, &revealed
}

func TestFileOpenInAvailable(t *testing.T) {
	reg, _, _ := newFileOpenInRegistry(t)
	wt := command.Context{Window: true, ActiveView: "thread", ActiveProjectID: "r", ActiveWorktreePath: "/wt"}
	ws := command.Context{Window: true, ActiveView: "thread", ActiveWorkspaceID: "w-2"}
	for _, tt := range []struct {
		call  string
		ctx   command.Context
		want  bool
		title string
	}{
		{"file.open-in", wt, true, "Open Worktree in Editor"},
		{"file.open-in --app com.apple.finder", wt, true, "Open Worktree in Finder"},
		{"file.open-in", ws, true, "Open Workspace in Editor"},
		{"file.open-in --app com.apple.finder", ws, true, "Open Workspace in Finder"},
		{"file.open-in", command.Context{Window: true, ActiveView: "pullrequests"}, false, "Open Worktree in Editor"},
		{"file.open-in", command.Context{}, true, "Open Worktree in Editor"}, // the CLI: its working directory
		{"file.open-in --app com.apple.finder --settings", command.Context{Window: true, ActiveView: "thread", ActiveWorktreePath: "/wt"}, true, "Open Settings File in Finder"},
	} {
		var got *command.Call
		for _, l := range reg.List(tt.ctx, true) {
			for _, c := range l.Calls {
				if c.Call == tt.call {
					got = &c
				}
			}
		}
		if got == nil || got.Available != tt.want || got.Title != tt.title {
			t.Errorf("%s in %+v = %+v, want available %v as %q", tt.call, tt.ctx, got, tt.want, tt.title)
		}
	}
}

func TestFileOpenIn(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	const vscode = "com.microsoft.VSCode"
	wt := command.Context{ActiveProjectID: "r", ActiveWorktreePath: "/wt"}
	tests := []struct {
		name     string
		ctx      command.Context
		args     map[string]string
		wantReq  any    // the desktop's request
		revealed string // or the folder shown in Finder
		wantErr  error
		wantCode connect.Code
	}{
		{name: "the worktree in the editor", ctx: wt, wantReq: command.OpenEditorParams{WorktreePath: "/wt"}},
		{name: "the worktree in Finder", ctx: wt, args: map[string]string{"app": pageapi.Finder}, wantReq: commandtest.Reveal{WorktreePath: "/wt"}},
		{name: "a file at a line", ctx: wt, args: map[string]string{"path": "/wt/a.go", "line": "12"},
			wantReq: command.OpenEditorParams{WorktreePath: "/wt", File: "/wt/a.go", Line: 12}},
		{name: "another base", args: map[string]string{"path": "~/src/x/a.go", "base": "~/src/x"},
			wantReq: command.OpenEditorParams{WorktreePath: "/Users/me/src/x", File: "/Users/me/src/x/a.go"}},
		{name: "with an app", ctx: wt, args: map[string]string{"app": " dev.zed.Zed "}, wantReq: command.OpenEditorParams{WorktreePath: "/wt", App: "dev.zed.Zed"}},
		{name: "a negative line", ctx: wt, args: map[string]string{"path": "/wt/a.go", "line": "-1"}, wantErr: command.ErrInvalidArgs},
		{name: "a file in Finder", ctx: wt, args: map[string]string{"path": "~/notes.md", "app": pageapi.Finder},
			wantReq: commandtest.Reveal{WorktreePath: "/wt", File: "/Users/me/notes.md"}},
		{name: "a workspace of its own folder", args: map[string]string{"workspace": "shop", "app": vscode},
			wantReq: command.OpenEditorParams{WorktreePath: "/workspaces/w-1", App: vscode}},
		{name: "a rooted workspace by name in any case, in Finder", args: map[string]string{"workspace": "MONO", "app": pageapi.Finder}, revealed: "/Users/me/mono"},
		{name: "the active workspace", ctx: command.Context{ActiveWorkspaceID: "w-2", Window: true, ActiveView: "projects"}, args: map[string]string{"app": pageapi.Finder},
			revealed: "/Users/me/mono"},
		{name: "an unknown workspace", args: map[string]string{"workspace": "nope", "app": vscode}, wantCode: connect.CodeNotFound},
		{name: "nothing to open", wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, be, revealed := newFileOpenInRegistry(t)
			_, err := reg.Invoke(context.Background(), tt.ctx, "file.open-in", tt.args)
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
			case err != nil:
				t.Fatal(err)
			}
			reqs := be.Requests()
			if tt.wantReq == nil && len(reqs) != 0 || tt.wantReq != nil && (len(reqs) != 1 || !commandtest.Equal(reqs[0], tt.wantReq)) {
				t.Errorf("requests = %v, want %v", reqs, tt.wantReq)
			}
			if want := []string{tt.revealed}; tt.revealed == "" && len(*revealed) != 0 || tt.revealed != "" && !slices.Equal(*revealed, want) {
				t.Errorf("revealed %v, want %q", *revealed, tt.revealed)
			}
		})
	}
}

// Open Worktree in Editor keeps its chord, and on the CLI opens the working directory's
// worktree, never the calling thread's.
func TestFileOpenInChordAndBase(t *testing.T) {
	reg, _, _ := newFileOpenInRegistry(t)
	c, _ := reg.Get("file.open-in")
	if !slices.Equal(c.Keybindings, []string{"cmd+shift+o"}) {
		t.Errorf("keybindings = %v", c.Keybindings)
	}
	i := slices.IndexFunc(c.Args, func(a command.ArgSpec) bool { return a.Name == "base" })
	if a := c.Args[i]; !a.DefaultToCwd || a.Context != command.ContextWorktree || a.DefaultToThreadEnv {
		t.Errorf("base = %+v, want the cwd default bound to the active worktree", a)
	}
}

// With no RevealFunc it falls back to RevealInFinder rather than calling nil. The folder does
// not exist, so `open -R` fails without showing Finder; the point is the error, not a panic.
func TestFileOpenInNilReveal(t *testing.T) {
	fake := workspacetest.New(bus.New())
	ctx := context.Background()
	missing := t.TempDir() + "/gone"
	if _, err := fake.Create(ctx, workspace.CreateOptions{Name: "mono", RootPath: missing}); err != nil {
		t.Fatal(err)
	}
	reg := newRegistry()
	if err := command.RegisterFileOpenIn(reg, command.FileOpenInDeps{Workspace: api.NewWorkspace(fake)}); err != nil {
		t.Fatal(err)
	}
	_, err := reg.Invoke(ctx, command.Context{}, "file.open-in", map[string]string{"workspace": "mono", "app": pageapi.Finder})
	if err == nil || !strings.Contains(err.Error(), "open -R "+missing) {
		t.Fatalf("err = %v, want RevealInFinder's error for %s", err, missing)
	}
}

// file.apps prints the read of that name, which looks for the apps again when asked.
func TestFileApps(t *testing.T) {
	reg, _, _ := newFileOpenInRegistry(t)
	data := commandtest.WithData(reg).Answer("file.apps", pageapi.FileAppsResult{Items: []pageapi.EditorApp{{Name: "Zed", BundleID: "dev.zed.Zed", Path: "/Applications/Zed.app"}}})
	res, err := reg.Invoke(context.Background(), command.Context{}, "file.apps", map[string]string{"refresh": "true"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(res.Message, "BUNDLE ID") || !strings.Contains(res.Message, "dev.zed.Zed") {
		t.Errorf("message = %q", res.Message)
	}
	data.Answer("file.apps", pageapi.FileAppsResult{Items: []pageapi.EditorApp{}})
	if res, _ := reg.Invoke(context.Background(), command.Context{}, "file.apps", nil); !strings.Contains(res.Message, "no known editor app") {
		t.Errorf("empty message = %q", res.Message)
	}
	var asked []string
	for _, q := range data.Asked() {
		asked = append(asked, q.ArgsJSON)
	}
	if want := []string{`{"refresh":true}`, `{}`}; !slices.Equal(asked, want) {
		t.Errorf("read with %v, want %v", asked, want)
	}
}
