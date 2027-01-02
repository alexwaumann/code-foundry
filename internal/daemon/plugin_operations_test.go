package daemon

import (
	"log/slog"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/action/actiontest"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// A read declared in pluginsdk/pageapi without its provider, or with two, is a page's call
// that fails in the app, and so is one whose provider has nothing to read from or answers
// with other fields than declared. The plugin store takes the daemon's list as it is.
func TestPageProviders(t *testing.T) {
	events := bus.New()
	journal := operationtest.NewJournal(events)
	threads, projects, workspaces := threadtest.New(events), projecttest.New(events), workspacetest.New(events)
	github := api.NewGh(ghtest.New(events))
	files := preview.PageFiles(t.TempDir(), paths.New(t.TempDir()), nil)
	providers, err := pageProviders(events, github, projecttest.NewGitStatuses(events), files, preview.NewPageLinks(files, "", slog.Default()),
		api.NewFilesystem(t.TempDir(), projects, preview.NewGrants(preview.NewFloor(t.TempDir(), paths.New(t.TempDir())))), threads, api.NewThread(threads, events), api.NewProject(projects, events), api.NewWorkspace(workspaces), desktoptest.New(journal), pluginFacts{}, appServices{
			settings: &api.Settings{}, update: &api.Update{}, notification: &api.Notification{}, skill: &api.Skill{}, health: &api.Health{},
			themes: &usertheme.Store{}, reports: theme.NewReports(), process: &pageop.AppProcess{},
			plugins: func() pageop.Plugins { return pageop.Plugins{} }, commands: command.NewRegistry(), appSkills: t.TempDir(),
		}, ownData{artifacts: &artifact.Store{}, ember: &ember.Store{}, memory: &memory.Store{}, search: &search.Store{}, dictation: &dictation.Store{}, workspaces: workspaces, actions: actiontest.New(events), terminals: terminaltest.New(events), holds: func() func(string) (string, string) { return func(string) (string, string) { return "", "" } }, kept: func() func(string) string { return func(string) string { return "" } }, operations: journal, requests: &request.Store{}, unsaved: unsaved.New(events), undos: undo.New(undo.Options{DB: dbtest.Open(t)})})
	if err != nil {
		t.Fatal(err)
	}
	if err := plugintest.CheckProviders(providers); err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: events,
		Providers: providers,
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = m.Close()
}
