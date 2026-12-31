package command_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

func TestProjectCreateAndPublish(t *testing.T) {
	// r-plain has no git, r-origin has origin; anything else is a git project without it.
	// r-made is the one in the projects directory.
	notGit := func(c command.Context) bool { return c.ActiveProjectID == "r-plain" }
	hasOrigin := func(c command.Context) bool { return c.ActiveProjectID == "r-origin" }
	deletable := func(c command.Context) bool { return c.ActiveProjectID == "r-made" }
	ghErr := connect.NewError(connect.CodeUnknown, errors.New("GraphQL: Name already exists on this account (createRepository)"))
	tests := []struct {
		name     string
		cmd      string
		uctx     command.Context
		args     map[string]string
		err      error
		wantMsg  string
		wantErr  string
		wantCall string // the backend request, as text
	}{
		{name: "create", cmd: "project.new", args: map[string]string{"name": "demo"},
			wantMsg: "created demo in /p/demo (repo-demo)", wantCall: "{demo}"},
		{name: "create needs a name", cmd: "project.new", wantErr: "name"},
		{name: "publish with the active project", cmd: "project.publish", uctx: command.Context{ActiveProjectID: "r1"},
			args:     map[string]string{"owner": "alexwaumann", "visibility": "public"},
			wantMsg:  "published demo to https://github.com/alexwaumann/demo (public)",
			wantCall: "{r1 alexwaumann REPOSITORY_VISIBILITY_PUBLIC}"},
		{name: "publish with an explicit project and name", cmd: "project.publish",
			args:     map[string]string{"project": "r2", "owner": "octo-org", "name": "app", "visibility": "internal"},
			wantMsg:  "published demo to https://github.com/octo-org/app (internal)",
			wantCall: "{r2 octo-org app REPOSITORY_VISIBILITY_INTERNAL}"},
		{name: "publish needs a visibility", cmd: "project.publish", uctx: command.Context{ActiveProjectID: "r1"},
			args: map[string]string{"owner": "me"}, wantErr: "visibility"},
		{name: "publish refuses other visibilities", cmd: "project.publish", uctx: command.Context{ActiveProjectID: "r1"},
			args: map[string]string{"owner": "me", "visibility": "secret"}, wantErr: "visibility"},
		{name: "publish is unavailable without git", cmd: "project.publish", uctx: command.Context{ActiveProjectID: "r-plain"},
			args: map[string]string{"owner": "me", "visibility": "public"}, wantErr: "project is not a git repository"},
		{name: "publish is unavailable with origin", cmd: "project.publish", uctx: command.Context{ActiveProjectID: "r-origin"},
			args: map[string]string{"owner": "me", "visibility": "public"}, wantErr: "project already has an origin remote"},
		{name: "gh's error passes through as is", cmd: "project.publish", uctx: command.Context{ActiveProjectID: "r1"},
			args: map[string]string{"owner": "me", "visibility": "private"}, err: ghErr,
			wantErr:  "GraphQL: Name already exists on this account (createRepository)",
			wantCall: "{r1 me REPOSITORY_VISIBILITY_PRIVATE}"},
		{name: "delete a project in the projects directory", cmd: "project.delete", uctx: command.Context{ActiveProjectID: "r-made"},
			wantMsg: "deleted r-made: its folder is in the Trash", wantCall: "{r-made false}"},
		{name: "the Add Project dialog deletes only what it made", cmd: "project.delete",
			uctx: command.Context{ActiveProjectID: "r-made", Window: true, ActiveView: "projects"}, args: map[string]string{"untouched": "true"},
			wantMsg: "deleted r-made: its folder is in the Trash", wantCall: "{r-made true}"},
		{name: "untouched is the window's", cmd: "project.delete", uctx: command.Context{ActiveProjectID: "r-made"},
			args: map[string]string{"untouched": "true"}, wantErr: "untouched"},
		{name: "delete is unavailable elsewhere", cmd: "project.delete", uctx: command.Context{ActiveProjectID: "r1"},
			wantErr: "not in the projects directory"},
		{name: "delete needs a project", cmd: "project.delete", wantErr: "missing --project (default: the active project; there is none)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.NewProjects{Err: tt.err}
			reg := newRegistry()
			if err := command.RegisterNewProjects(reg, command.NewProjectDeps{Backend: b, NotGit: notGit, HasOrigin: hasOrigin, Deletable: deletable}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.uctx, tt.cmd, tt.args, command.Confirmed(true))
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want containing %q", err, tt.wantErr)
				}
				if tt.err != nil && connect.CodeOf(err) != connect.CodeOf(tt.err) {
					t.Errorf("code = %v, want %v", connect.CodeOf(err), connect.CodeOf(tt.err))
				}
			} else if err != nil {
				t.Fatal(err)
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			var call string
			if reqs := b.Requests(); len(reqs) > 0 {
				call = strings.Join(strings.Fields(fmt.Sprint(reqs[0])), " ")
			}
			if call != tt.wantCall {
				t.Errorf("request = %q, want %q", call, tt.wantCall)
			}
		})
	}
}

// project.delete asks with the project's folder under the question, written from the home
// folder; where the folder is not known, it says "Its folder".
func TestProjectDeleteConfirm(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip("no home folder")
	}
	tests := []struct {
		name   string
		folder func(context.Context, string) string
		detail string
	}{
		{name: "the folder known", folder: func(context.Context, string) string { return filepath.Join(home, "src", "standup-bot") },
			detail: "~/src/standup-bot goes to the Trash with everything in it. GitHub is not touched."},
		{name: "the folder not known", folder: func(context.Context, string) string { return "" },
			detail: "Its folder goes to the Trash with everything in it. GitHub is not touched."},
		{name: "no Folder", detail: "Its folder goes to the Trash with everything in it. GitHub is not touched."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			deps := command.NewProjectDeps{Backend: &commandtest.NewProjects{}, Folder: tt.folder, Deletable: func(command.Context) bool { return true }}
			if err := command.RegisterNewProjects(reg, deps); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(t.Context(), command.Context{}, "project.delete", map[string]string{"project": "standup-bot"})
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a ConfirmError", err)
			}
			if ce.Message != "Delete “standup-bot” and its folder?" || ce.Detail != tt.detail || ce.Label != "Delete project" {
				t.Errorf("asked %q / %q / %q, want the question, %q and Delete project", ce.Message, ce.Detail, ce.Label, tt.detail)
			}
		})
	}
}

func TestProjectCreateUnconfigured(t *testing.T) {
	reg := newRegistry()
	if err := command.RegisterNewProjects(reg, command.NewProjectDeps{}); err != nil {
		t.Fatal(err)
	}
	_, err := reg.Invoke(context.Background(), command.Context{}, "project.new", map[string]string{"name": "x"})
	if connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Fatalf("err = %v", err)
	}
	// Without predicates, publish is available for any project.
	if _, ok := reg.Get("project.publish"); !ok {
		t.Fatal("not registered")
	}
	for _, l := range reg.List(command.Context{ActiveProjectID: "r"}, false) {
		if l.Name == "project.publish" {
			return
		}
	}
	t.Error("project.publish unavailable with a project and no predicates")
}

// From the CLI, project.publish defaults to the working directory's project (the
// CLI sends it as --project; the project ref resolver takes a path inside a worktree), so
// an agent runs it from its worktree. When, and so the not-git and has-origin reasons,
// see the project the path resolves to.
func TestProjectPublishFromWorkingDirectory(t *testing.T) {
	projects := []*v1.Project{
		{Id: "r1", Name: "demo", Worktrees: []*v1.Worktree{{Path: "/src/demo"}, {Path: "/wt/demo-feat"}}},
		{Id: "r-origin", Name: "shop", Worktrees: []*v1.Worktree{{Path: "/src/shop"}}},
	}
	tests := []struct {
		name     string
		cwd      string
		wantErr  string
		wantCode connect.Code
		wantCall string
	}{
		{name: "a worktree root", cwd: "/wt/demo-feat",
			wantCall: "{r1 me REPOSITORY_VISIBILITY_PUBLIC}"},
		{name: "a subdirectory of the main checkout", cwd: "/src/demo/cmd/x",
			wantCall: "{r1 me REPOSITORY_VISIBILITY_PUBLIC}"},
		{name: "a project with origin says so", cwd: "/src/shop/web", wantErr: "project already has an origin remote"},
		{name: "outside every project names the directory", cwd: "/tmp/scratch",
			wantErr: "/tmp/scratch is not inside a registered project", wantCode: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			b := &commandtest.NewProjects{}
			hasOrigin := func(c command.Context) bool { return c.ActiveProjectID == "r-origin" }
			if err := command.RegisterProject(reg, &commandtest.Project{Projects: projects}, nil); err != nil {
				t.Fatal(err)
			}
			if err := command.RegisterNewProjects(reg, command.NewProjectDeps{Backend: b, HasOrigin: hasOrigin}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, "project.publish",
				map[string]string{"project": tt.cwd, "owner": "me", "visibility": "public"})
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want containing %q", err, tt.wantErr)
				}
				if tt.wantCode == connect.CodeInvalidArgument && !errors.Is(err, command.ErrInvalidArgs) {
					t.Errorf("err = %v, want an invalid argument", err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			var call string
			if reqs := b.Requests(); len(reqs) > 0 {
				call = strings.Join(strings.Fields(fmt.Sprint(reqs[0])), " ")
			}
			if call != tt.wantCall {
				t.Errorf("request = %q, want %q", call, tt.wantCall)
			}
		})
	}
}

// Only project.publish defaults to the working directory: the other project verbs
// change or remove what they name, and take it explicitly.
func TestOnlyPublishDefaultsToTheWorkingDirectory(t *testing.T) {
	reg := newRegistry()
	if err := command.RegisterProject(reg, &commandtest.Project{}, nil); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterNewProjects(reg, command.NewProjectDeps{Backend: &commandtest.NewProjects{}}); err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, c := range reg.List(command.Context{}, true) {
		if !strings.HasPrefix(c.Name, "project.") {
			continue
		}
		for _, a := range c.Args {
			if a.Name != "project" {
				continue
			}
			n++
			if a.DefaultToCwd != (c.Name == "project.publish") {
				t.Errorf("%s --project DefaultToCwd = %v", c.Name, a.DefaultToCwd)
			}
		}
	}
	if n < 5 {
		t.Errorf("%d project verbs with --project, want the lot", n)
	}
}
