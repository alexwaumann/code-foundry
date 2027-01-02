package command_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// worktree.delete with ask opens the Remove Worktree dialog on the worktree as its project has it,
// with what the call says of its branch and holds, and removes nothing before the user's answer.
// The main checkout, and a path that no project has, are refused at once.
func TestWorktreeDeleteAsk(t *testing.T) {
	reg := newRegistry()
	p := &commandtest.Project{Projects: []*v1.Project{
		{Id: "r1", Name: "app", Path: "/src/app", Git: true, Worktrees: []*v1.Worktree{{Path: "/src/app", IsMain: true}, {Path: "/wt/app-fix", Branch: "cf/fix"}}},
	}}
	if err := command.RegisterProject(reg, p, nil); err != nil {
		t.Fatal(err)
	}
	params, err := shownBy(t, reg, "worktree.delete", map[string]string{"worktree": "/wt/app-fix", "delete-branch": "true"})
	if err != nil || params["project"] != "r1" || params["worktree"] != "/wt/app-fix" || params["delete-branch"] != "true" || params["force"] != "" {
		t.Fatalf("params = %v, %v: want the worktree, its project and delete-branch", params, err)
	}
	if _, err := shownBy(t, reg, "worktree.delete", map[string]string{"worktree": "/src/app"}); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "the main checkout of app") {
		t.Errorf("the main checkout: err = %v, want an invalid argument", err)
	}
	// A path that no project has is not found, as one removed meanwhile: the call is well formed.
	if _, err := shownBy(t, reg, "worktree.delete", map[string]string{"worktree": "/elsewhere"}); connect.CodeOf(err) != connect.CodeNotFound || !strings.Contains(err.Error(), "not a worktree of a registered project") {
		t.Errorf("a path no project has: err = %v, want not found", err)
	}
	for _, r := range p.Requests() {
		if _, ok := r.(command.RemoveWorktreeParams); ok {
			t.Fatal("ask removed the worktree")
		}
	}
}

// pickFixture is worktree.cleanup over a project whose worktrees /wt/a and /wt/b would go by the dry
// run, of which the cleanup after the fetch keeps the ones in kept.
func pickFixture(t *testing.T, kept ...string) (*command.Registry, *commandtest.Project) {
	t.Helper()
	a, b := cleanWt("cf/a", "/wt/a"), cleanWt("cf/b", "/wt/b")
	removed := []*v1.RemovedWorktree{{Worktree: a, Reason: inMain, Kind: v1.CleanupKind_CLEANUP_KIND_MERGED}, {Worktree: b, Reason: inMain, Kind: v1.CleanupKind_CLEANUP_KIND_MERGED}}
	project := &commandtest.Project{
		Projects: []*v1.Project{{Id: "r1", Name: "proj", Path: "/p", Remotes: []string{"origin"}, Git: true, Worktrees: []*v1.Worktree{{Path: "/p", IsMain: true}, a, b}}},
		OnCleanup: func(req *v1.CleanupWorktreesRequest) (*v1.CleanupWorktreesResponse, error) {
			res := &v1.CleanupWorktreesResponse{ProjectId: "r1"}
			for _, r := range removed {
				switch path := r.GetWorktree().GetPath(); {
				case req.GetPath() != "" && req.GetPath() != path:
				case !req.GetDryRun() && strings.Contains(strings.Join(kept, " "), path):
					if req.GetPath() != "" {
						return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%s was not removed: a thread uses it", r.GetWorktree().GetBranch()))
					}
				default:
					res.Removed = append(res.Removed, r)
				}
			}
			return res, nil
		},
	}
	reg := newRegistry()
	if err := command.RegisterProjectCleanup(reg, command.ProjectCleanupDeps{Project: project, GitOps: &commandtest.GitOps{}}); err != nil {
		t.Fatal(err)
	}
	return reg, project
}

// worktree.cleanup with ask opens the Clean Up Worktrees dialog on the project, with the worktrees
// that the call picked; one that the cleanup would not remove is refused before anything opens.
func TestWorktreeCleanupAsk(t *testing.T) {
	reg, _ := pickFixture(t)
	params, err := shownBy(t, reg, "worktree.cleanup", map[string]string{"project": "proj"})
	if err != nil || params["project"] != "r1" || params["worktree"] != "" {
		t.Fatalf("params = %v, %v: want the project's id and no picks", params, err)
	}
	params, err = shownBy(t, reg, "worktree.cleanup", map[string]string{"project": "r1", "worktree": "/wt/b"})
	if err != nil || params["worktree"] != "/wt/b" {
		t.Fatalf("params = %v, %v: want /wt/b picked", params, err)
	}
	if _, err := shownBy(t, reg, "worktree.cleanup", map[string]string{"project": "r1", "worktree": "/p"}); !errors.Is(err, command.ErrInvalidArgs) ||
		!strings.Contains(err.Error(), "/p is not one that the cleanup removes now") {
		t.Fatalf("err = %v, want the main checkout refused", err)
	}
}

// The picked worktrees go and the others stay; one that the rule keeps after the fetch stays too,
// and the message says why.
func TestWorktreeCleanupPicks(t *testing.T) {
	tests := []struct {
		name, picks string
		kept        []string
		wantMsg     string
		wantPaths   []string
	}{
		{name: "one of two", picks: "/wt/b", wantMsg: "Removed 1 worktree: cf/b", wantPaths: []string{"/wt/b"}},
		{name: "both, one kept after the fetch", picks: "/wt/a\n/wt/b", kept: []string{"/wt/a"},
			wantMsg: "Removed 1 worktree: cf/b; kept cf/a was not removed: a thread uses it", wantPaths: []string{"/wt/b"}},
		{name: "a pick that would not go", picks: "/wt/c", wantMsg: "/wt/c is not one that the cleanup removes now"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _ := pickFixture(t, tt.kept...)
			res, err := reg.Invoke(context.Background(), command.Context{}, "worktree.cleanup", map[string]string{"project": "r1", "worktree": tt.picks}, command.Confirmed(true))
			if tt.wantPaths == nil {
				if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %v, want %q", err, tt.wantMsg)
				}
				return
			}
			if err != nil || res.Message != tt.wantMsg {
				t.Fatalf("message = %q, %v; want %q", res.Message, err, tt.wantMsg)
			}
			var paths []string
			for _, w := range res.JSON.(pageapi.CleanedWorktrees).Removed {
				paths = append(paths, w.Path)
			}
			if strings.Join(paths, " ") != strings.Join(tt.wantPaths, " ") {
				t.Errorf("removed %v, want %v", paths, tt.wantPaths)
			}
		})
	}
}

// With nothing that would go there is nothing to ask: no dialog opens, and the call answers as a
// run that found nothing does, ok with none removed, for the window and the command line alike.
// Nothing is fetched. A pick is still refused when it would not go.
func TestWorktreeCleanupAskNone(t *testing.T) {
	for who, ctx := range map[string]command.Context{"the window": theWindow, "the user's own terminal": ownTerminal} {
		t.Run(who, func(t *testing.T) {
			reg := newRegistry()
			project := &commandtest.Project{
				Projects: []*v1.Project{{Id: "r1", Name: "proj", Path: "/p", Remotes: []string{"origin"}, Git: true}},
				OnCleanup: func(*v1.CleanupWorktreesRequest) (*v1.CleanupWorktreesResponse, error) {
					return &v1.CleanupWorktreesResponse{ProjectId: "r1"}, nil
				},
			}
			ops := &commandtest.GitOps{}
			if err := errors.Join(
				command.RegisterProject(reg, project, nil),
				command.RegisterProjectCleanup(reg, command.ProjectCleanupDeps{Project: project, GitOps: ops}),
			); err != nil {
				t.Fatal(err)
			}
			e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			reg.SetDialogs(command.AppDialogs{Emitter: e})
			res, err := reg.Invoke(t.Context(), ctx, "worktree.cleanup", map[string]string{"project": "proj"}, command.Ask())
			got, ok := res.JSON.(pageapi.CleanedWorktrees)
			if err != nil || !ok || got.ProjectID != "r1" || got.Removed == nil || len(got.Removed) != 0 || res.Message != "No merged worktrees to remove" {
				t.Fatalf("res = %+v, err = %v: want ok with none removed", res, err)
			}
			if len(e.Intents()) != 0 || len(ops.Requests()) != 0 {
				t.Fatalf("intents %v, git %v: want no dialog and no fetch", e.Intents(), ops.Requests())
			}
			if _, err := reg.Invoke(t.Context(), ctx, "worktree.cleanup", map[string]string{"project": "r1", "worktree": "/wt/a"}, command.Ask()); !errors.Is(err, command.ErrInvalidArgs) {
				t.Fatalf("err = %v, want the pick that would not go refused", err)
			}
		})
	}
}

// The Clean Up Worktrees dialog that finds none that would go by the time it shows (another run
// removed them) answers nothing: the caller hears the cleanup's answer with none removed, as when
// the daemon finds so first, and nothing is fetched or removed. A dialog that always has something
// to ask refuses that answer.
func TestWorktreeCleanupDialogFindsNothing(t *testing.T) {
	for who, ctx := range map[string]command.Context{"a page's click": pageClick, "the user's own terminal": ownTerminal} {
		t.Run(who, func(t *testing.T) {
			reg, project := pickFixture(t)
			if err := command.RegisterDialogAnswers(reg); err != nil {
				t.Fatal(err)
			}
			answered := make(chan error, 1)
			window := dialogWindow{shown: make(chan shownView, 8), do: func(_ string, p map[string]string) {
				_, err := reg.Invoke(context.Background(), theWindow, "dialog.answered", map[string]string{"dialog": p["id"], "window": p["window"], "answer": "nothing"})
				answered <- err
			}}
			reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: windowdialog.New[command.DialogAnswer](&frontWindows{open: []string{"w1"}}, command.DialogWords)})
			res, err := reg.Invoke(t.Context(), ctx, "worktree.cleanup", map[string]string{"project": "r1"}, command.Ask())
			select {
			case err := <-answered:
				if err != nil {
					t.Fatalf("dialog.answered nothing: %v", err)
				}
			default:
				t.Fatalf("res = %+v, err = %v: the dialog was not shown", res, err)
			}
			got, ok := res.JSON.(pageapi.CleanedWorktrees)
			if err != nil || !ok || got.ProjectID != "r1" || len(got.Removed) != 0 || res.Message != "No merged worktrees to remove" {
				t.Fatalf("res = %+v, err = %v: want ok with none removed", res, err)
			}
			for _, r := range project.Requests() {
				if c, ok := r.(*v1.CleanupWorktreesRequest); ok && !c.GetDryRun() {
					t.Fatalf("a cleanup ran: %v", c)
				}
			}
		})
	}
	env := newDialogEnv(t, func(env dialogEnv, _ string, p map[string]string) {
		if err := env.answer(p, "nothing", ""); err == nil || !strings.Contains(err.Error(), "always has something to ask") {
			panic(fmt.Sprintf("nothing for the Add Project dialog: %v", err))
		}
		_ = env.answer(p, "declined", "")
	})
	if _, err := env.reg.Invoke(t.Context(), pageClick, "project.add", nil, command.Ask()); errCode(err) != pageapi.Declined {
		t.Fatalf("err = %v, want the dialog left to the user's no", err)
	}
}
