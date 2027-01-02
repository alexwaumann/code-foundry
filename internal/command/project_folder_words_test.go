package command_test

import (
	"context"
	"errors"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A project whose folder cannot be read, such as one the user moved, says why in project list
// (in place of "(no git)", which is not known then), and Remove does not say that its folder
// stays where it is.
func TestProjectFolderGoneWords(t *testing.T) {
	reg := newRegistry()
	if err := command.RegisterProject(reg, &commandtest.Project{Projects: []*v1.Project{
		{Id: "p-gone", Name: "notes", Path: "/src/notes"}, {Id: "p-ok", Name: "app", Path: "/src/app"},
	}}, nil); err != nil {
		t.Fatal(err)
	}
	item := func(s pageapi.ProjectSummary) pageapi.ProjectListItem {
		return pageapi.ProjectListItem{ProjectSummary: s}
	}
	commandtest.WithData(reg).Answer("project.list", pageapi.ProjectListResult{Items: []pageapi.ProjectListItem{
		item(pageapi.ProjectSummary{ID: "p-gone", Name: "notes", Path: "/src/notes", Error: "its folder is not there: moved or deleted"}),
		item(pageapi.ProjectSummary{ID: "p-ok", Name: "app", Path: "/src/app"}),
	}})
	ctx := context.Background()
	res, err := reg.Invoke(ctx, command.Context{}, "project.list", nil)
	if err != nil {
		t.Fatal(err)
	}
	if want := "notes (p-gone) /src/notes (its folder is not there: moved or deleted)\napp (p-ok) /src/app (no git)"; res.Message != want {
		t.Errorf("list:\n%s\nwant:\n%s", res.Message, want)
	}
	for _, tt := range []struct{ id, want string }{
		{"p-gone", "Remove “notes” from Code Foundry?\nIts actions, settings and places in workspaces are deleted. Adding it again does not bring them back. Nothing on disk is touched. Threads in it lose their worktree."},
		{"p-ok", "Remove “app” from Code Foundry?\nIts actions, settings and places in workspaces are deleted. Adding it again does not bring them back. The folder stays where it is. Threads in it lose their worktree."},
	} {
		_, err := reg.Invoke(ctx, command.Context{}, "project.remove", map[string]string{"project": tt.id})
		var ce *command.ConfirmError
		if !errors.As(err, &ce) || ce.Text() != tt.want {
			t.Errorf("remove %s: %v, want %q", tt.id, err, tt.want)
		}
	}
}
