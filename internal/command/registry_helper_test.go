package command_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// newRegistry is an empty registry whose reads of the app's resources answer null (the
// zero value) unless a test gives them a value (commandtest.Data).
func newRegistry() *command.Registry {
	r := command.NewRegistry()
	r.SetData(commandtest.NewData())
	return r
}

// pageData reads the app's resources through the page operations over d, as the daemon does.
func pageData(t *testing.T, d pageop.Deps) command.DataBackend {
	t.Helper()
	providers, err := pageop.Providers(d)
	if err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: d.Bus,
		Providers: providers,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return api.NewData(m)
}
