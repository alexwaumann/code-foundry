package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// pageProviders answer what a page asks of the host, with the services the app's windows use.
// The test beside this file checks that they are there for every declared operation.
func pageProviders(events *bus.Bus, github *api.Gh, git project.CheckoutReader, files *fsx.Reader, links *preview.PageLinks, edits *api.Filesystem, threads *api.Thread, projects *api.Project, workspaces *api.Workspace, apps desktop.Launcher, facts pluginFacts) ([]plugin.Provider, error) {
	return pageop.Providers(pageop.Deps{
		Bus: events, Gh: github, Git: git, Files: files, Links: links, Thread: threads, Project: projects, Workspace: workspaces,
		ThreadPullRequest: facts.threadPullRequest, Checkout: facts.Checkout, CheckEdit: edits.CheckEdit, Desktop: apps,
	})
}
