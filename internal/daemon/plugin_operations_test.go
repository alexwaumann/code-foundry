package daemon

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// A read declared in pluginsdk/pageapi without its provider, or with two, is a page's call
// that fails in the app, and so is one whose provider has nothing to read from or answers
// with other fields than declared. The plugin store takes the daemon's list as it is.
func TestPageProviders(t *testing.T) {
	events := bus.New()
	github := api.NewGh(ghtest.New(events))
	providers, err := pageProviders(events, github, projecttest.NewGitStatuses(events), preview.PageFiles(t.TempDir(), paths.New(t.TempDir()), nil))
	if err != nil {
		t.Fatal(err)
	}
	if err := plugintest.CheckProviders(providers); err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: events,
		Providers: providers, Resources: github,
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = m.Close()
}
