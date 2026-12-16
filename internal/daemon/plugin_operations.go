package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/search"
)

// ownData are the stores that pages read without a service of the app in between.
type ownData struct {
	ember      *ember.Store
	memory     *memory.Store
	search     *search.Store
	dictation  *dictation.Store
	workspaces workspaceDirs
	actions    action.Store
}

// pageProviders answer what a page asks of the host, with the services the app's windows use.
// The test beside this file checks that they are there for every declared operation.
func pageProviders(events *bus.Bus, github *api.Gh, git project.CheckoutReader, files *fsx.Reader, links *preview.PageLinks, finder *api.Filesystem, store pageop.ThreadStore, threads *api.Thread, projects *api.Project, workspaces *api.Workspace, apps desktop.Launcher, facts pluginFacts, own ownData) ([]plugin.Provider, error) {
	return pageop.Providers(pageop.Deps{
		Bus: events, Gh: github, Git: git, Files: files, Links: links, Thread: threads, Threads: pageop.NewThreads(store, api.ThreadMessages()), Project: projects, Workspace: workspaces,
		ThreadPullRequest: facts.threadPullRequest, Checkout: facts.Checkout, CheckEdit: finder.CheckEdit, Desktop: apps,
		ActionRuns: func() []action.Run { return own.actions.Snapshot().Runs }, ReadWorkspaceFolders: own.workspaces.EnsureDirs,
		Finder: finder, Ember: own.ember, Memory: own.memory, Searches: own.search, Dictation: own.dictation,
	})
}
