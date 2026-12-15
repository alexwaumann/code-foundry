package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// pageProviders answer what a page reads from the host. The test beside this file checks
// that they are there for every declared read.
func pageProviders(events *bus.Bus, github *api.Gh, git project.GitStatusReader) ([]plugin.Provider, error) {
	return pageop.Providers(pageop.Deps{Bus: events, Gh: github, Git: git})
}
