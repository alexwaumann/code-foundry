package command_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The lists of projects, workspaces, editors and plugins' environments, and the settings file,
// are one read each, which the text shows and --json is.
func TestListCommandsReadOnce(t *testing.T) {
	for _, tt := range []struct {
		cmd, resource string
		register      func(*command.Registry) error
		next          func(n int) any
		want          string
	}{
		{"project.list", "project.list", func(r *command.Registry) error { return command.RegisterProject(r, &commandtest.Project{}, nil) },
			func(n int) any {
				return pageapi.ProjectListResult{Projects: []pageapi.ProjectSummary{{ID: "p-1", Name: fmt.Sprintf("answer%d", n), Path: "/src/app", Git: true}}}
			}, "answer1 (p-1) /src/app"},
		{"workspace.list", "workspace.list", func(r *command.Registry) error {
			return command.RegisterWorkspace(r, codefoundryv1connect.UnimplementedWorkspaceServiceHandler{})
		}, func(n int) any {
			return pageapi.WorkspaceListResult{Workspaces: []pageapi.WorkspaceSummary{{ID: "w-1", Name: fmt.Sprintf("answer%d", n), Members: []string{}, Skills: []string{}, ManagedDir: "/m"}}}
		}, "answer1 (w-1): 0 projects, folder /m"},
		{"settings.path", "settings.file", func(r *command.Registry) error {
			return command.RegisterSettings(r, codefoundryv1connect.UnimplementedSettingsServiceHandler{}, nil)
		}, func(n int) any {
			return pageapi.SettingsFileState{Path: fmt.Sprintf("/answer%d/settings.toml", n), Issues: []pageapi.SettingIssue{}, RestartPending: []string{}}
		}, "/answer1/settings.toml"},
		{"worktree.editors", "editor.list", func(r *command.Registry) error { return command.RegisterGitOps(r, command.GitOpsDeps{}) },
			func(n int) any {
				return pageapi.EditorListResult{Editors: []pageapi.EditorApp{{Name: fmt.Sprintf("answer%d", n), BundleID: "com.x", Path: "/Applications/X.app"}}}
			}, "answer1  com.x"},
		{"plugin.env", "plugin.environment", func(r *command.Registry) error { return command.RegisterPlugin(r, &commandtest.Plugin{}) },
			func(n int) any {
				return pageapi.PluginEnvironmentList{Environments: []pageapi.PluginEnvironment{{Plugin: fmt.Sprintf("answer%d", n), Variables: []string{"TOKEN"},
					PathPrepend: []string{}, AddDirs: []string{}, Projects: []string{}, Issues: []string{}}}}
			}, "plugin answer1\n  scope: every project\n  env TOKEN"},
	} {
		t.Run(tt.cmd, func(t *testing.T) {
			r := command.NewRegistry()
			if err := tt.register(r); err != nil {
				t.Fatal(err)
			}
			data := changingData(r, tt.resource, tt.next)
			res, err := r.Invoke(context.Background(), command.Context{}, tt.cmd, nil)
			if err != nil {
				t.Fatal(err)
			}
			readOnce(t, data, res, tt.want)
		})
	}
}
