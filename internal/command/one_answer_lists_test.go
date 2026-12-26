package command_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The lists of projects, workspaces and editors, a plugin with its environment, and the settings
// file, are one read each, which the text shows and --json is.
func TestListCommandsReadOnce(t *testing.T) {
	for _, tt := range []struct {
		cmd, resource string
		args          map[string]string
		register      func(*command.Registry) error
		next          func(n int) any
		want          string
	}{
		{"project.list", "project.list", nil, func(r *command.Registry) error { return command.RegisterProject(r, &commandtest.Project{}, nil) },
			func(n int) any {
				return pageapi.ProjectListResult{Items: []pageapi.ProjectListItem{{ProjectSummary: pageapi.ProjectSummary{ID: "p-1", Name: fmt.Sprintf("answer%d", n), Path: "/src/app", Git: true}}}}
			}, "answer1 (p-1) /src/app"},
		{"workspace.list", "workspace.list", nil, func(r *command.Registry) error {
			return command.RegisterWorkspace(r, listWorkspaces{}, nil, nil)
		}, func(n int) any {
			return pageapi.WorkspaceListResult{Items: []pageapi.WorkspaceSummary{{ID: "w-1", Name: fmt.Sprintf("answer%d", n), ProjectIDs: []string{}, Skills: []string{}, ManagedDir: "/m"}}}
		}, "answer1 (w-1): 0 projects, folder /m"},
		{"file.apps", "file.apps", nil, func(r *command.Registry) error { return command.RegisterFileOpenIn(r, command.FileOpenInDeps{}) },
			func(n int) any {
				return pageapi.FileAppsResult{Items: []pageapi.EditorApp{{Name: fmt.Sprintf("answer%d", n), BundleID: "com.x", Path: "/Applications/X.app"}}}
			}, "answer1  com.x"},
		{"plugin.list", "plugin.list", map[string]string{"plugin": "p"}, func(r *command.Registry) error { return command.RegisterPlugin(r, &commandtest.Plugin{}) },
			func(n int) any {
				return pageapi.Plugins{Items: []pageapi.PluginDetails{{Name: "p", Environment: &pageapi.PluginEnvironment{Plugin: "p", Variables: []string{fmt.Sprintf("ANSWER%d", n)},
					PathPrepend: []string{}, AddDirs: []string{}, Issues: []string{}}}}}
			}, "plugin p\n  scope: every thread\n  env ANSWER1"},
	} {
		t.Run(tt.cmd, func(t *testing.T) {
			r := command.NewRegistry()
			if err := tt.register(r); err != nil {
				t.Fatal(err)
			}
			data := changingData(r, tt.resource, tt.next)
			res, err := r.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args)
			if err != nil {
				t.Fatal(err)
			}
			readOnce(t, data, res, tt.want)
		})
	}
}
