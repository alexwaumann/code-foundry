package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// ownData are the stores that pages read without a service of the app in between.
type ownData struct {
	ember      *ember.Store
	artifacts  *artifact.Store
	memory     *memory.Store
	search     *search.Store
	dictation  *dictation.Store
	workspaces workspaceDirs
	actions    action.Store
	terminals  terminal.Store
	// holds is what keeps worktrees from cleanup besides Git (cleanupHolders), kept why an
	// undo holds one (undoHolds.look).
	holds      func() func(path string) (thread, terminal string)
	kept       func() func(path string) string
	operations *operation.Journal
	requests   pageop.Requests
	unsaved    *unsaved.Store
	undos      pageop.Undos
}

// appServices tell about the app itself: what it is set to, what is installed and what it can do.
type appServices struct {
	settings     *api.Settings
	update       *api.Update
	notification *api.Notification
	skill        *api.Skill
	health       *api.Health
	themes       *usertheme.Store
	reports      *theme.Reports
	process      *pageop.AppProcess
	// plugins is called once the plugin store is there, which takes these providers.
	plugins  func() pageop.Plugins
	commands *command.Registry
	// appSkills is the folder every thread's claude loads besides its checkout (paths.Paths.Claude).
	appSkills string
}

// pageProviders answer what a page asks of the host, with the services the app's windows use.
// The test beside this file checks that they are there for every declared operation.
func pageProviders(events *bus.Bus, github *api.Gh, git project.CheckoutReader, files *fsx.Reader, links *preview.PageLinks, finder *api.Filesystem, store pageop.ThreadStore, threads *api.Thread, projects *api.Project, workspaces *api.Workspace, apps desktop.Store, facts pluginFacts, app appServices, own ownData) ([]plugin.Provider, error) {
	return pageop.Providers(pageop.Deps{
		Bus: events, Gh: github, PullRequests: github, Git: git, Files: files, Links: links, Thread: threads, Threads: pageop.NewThreads(store, api.ThreadMessages()), Project: projects, Workspace: workspaces,
		ThreadPullRequest: facts.threadPullRequest, Checkout: facts.Checkout, CheckEdit: finder.CheckEdit, Unsaved: own.unsaved, Desktop: apps,
		ReadWorkspaceFolders: own.workspaces.EnsureDirs,
		Actions:              own.actions, Terminals: own.terminals, CleanupHolds: own.holds, CleanupKept: own.kept, Operations: own.operations, Requests: own.requests,
		Settings: app.settings, Update: app.update, Notification: app.notification, Skill: app.skill, Health: app.health, App: app.process,
		Themes: app.themes, ThemeReports: app.reports, Plugins: app.plugins, Commands: app.commands,
		Finder: finder, AppSkills: app.appSkills, Artifacts: own.artifacts, Ember: own.ember, Memory: own.memory, Searches: own.search, Dictation: own.dictation, Undos: own.undos,
	})
}
