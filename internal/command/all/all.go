// Package all registers every command domain into a registry. It is the one place the
// daemon wires commands to their dependencies: adding a domain means adding a field to
// Deps and one Register call here.
package all

import (
	"context"
	"errors"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/composer"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
)

// Deps are the dependencies of all command domains.
type Deps struct {
	Daemon  command.DaemonInfo
	Emitter command.Emitter
	// Presence says whether a window shows a thread. Nil fields read as no GUI.
	Presence command.PresenceDeps
	// Terminal backs terminal.* (terminal.new also reads Project and Thread to find a
	// shell's owner). Nil registers the commands, so they list but fail with Unimplemented.
	Terminal command.TerminalBackend
	// IsShellTerminal reports whether a terminal is one a terminal tab shows (a shell
	// terminal.new started, or an action run; termlabel.IsPanel); it gates
	// terminal.remove. Nil: any terminal.
	IsShellTerminal func(id string) bool
	// AwaitTerminalOutput blocks until a new terminal has printed something (its
	// prompt); terminal.new --run waits with it before typing. Nil: it types at once.
	AwaitTerminalOutput func(ctx context.Context, id string) error
	// TerminalBracketedPaste reports whether a terminal reads bracketed pastes;
	// terminal.new --run then pastes its command. Nil: it types it.
	TerminalBracketedPaste func(ctx context.Context, id string) (bool, error)
	// TerminalAtPrompt reports whether a terminal's shell is at its prompt now;
	// terminal.quick --run types into a busy quick terminal never. Nil: not checked.
	TerminalAtPrompt func(ctx context.Context, id string) (bool, error)
	// Project backs project.*. Nil works like Terminal.
	Project command.ProjectBackend
	// NotGit reports a context in a project without git: it gates worktree.new, .delete and .cleanup,
	// git.init, and (unless GitOps.NotGit is set) git.fetch, git.pull, git.push,
	// pr.create and pr.open. Nil: every project is git.
	NotGit command.NotGitFunc
	// Clone backs project.add --repo. Nil makes it fail with Unimplemented.
	Clone command.CloneFunc
	// Projects backs project.new, project.publish and project.delete (its NotGit
	// defaults to NotGit). A nil Backend works like Terminal.
	NewProjects command.NewProjectDeps
	// Thread backs thread.*, and tells other commands of the thread they run in. Nil works like
	// Terminal, for what only lists the commands.
	Thread command.ThreadBackend
	// GitOps backs git.*, pr.*, file.open-in and url.open.
	// A nil Backend works like Terminal; a nil Link is Thread (pr.create links its pull
	// request to the calling thread, as pr.revert does with Thread).
	GitOps command.GitOpsDeps
	// Gh backs pr.revert, pr.merge, pr.request-review, pr.get, pr.review, pr.comment,
	// pr.draft, pr.auto-merge, pr.checkbox and pr.close (the pull request detail panel's
	// actions), and reads the pull request for pr.task (which also uses Project, Thread,
	// GitOps.Backend and Emitter). Nil works like Terminal.
	Gh command.GhBackend
	// Settings backs settings.* and theme.*. Nil works like
	// Terminal.
	Settings command.SettingsBackend
	// Backdrops backs backdrop.import and backdrop.remove. Nil works like Terminal.
	Backdrops command.BackdropBackend
	// Reveal shows a file in Finder (file.open-in of a workspace or the settings file). Nil: command.RevealInFinder.
	Reveal command.RevealFunc
	// Update backs app.*. Nil works like Terminal.
	Update command.UpdateBackend
	// Restart backs app.restart, Stop daemon.stop, OpenWindow app.open (see command.AppDeps).
	// Nil makes each fail.
	Restart    func()
	Stop       func() error
	OpenWindow func() (string, error)
	// Requests backs request.*, and is not what the commands of threads ask (Registry.SetUserQueue).
	// Nil: nothing waits, and nothing can be answered.
	Requests command.RequestBackend
	// Workspace backs workspace.*. Nil works like Terminal.
	Workspace command.WorkspaceBackend
	// Undos keeps what changes took, for undo.*; nil records nothing, and undo.run has nothing to take.
	Undos command.UndoStore
	// UndoLines shows what threads and pages change by their own acts in their threads; nil shows nothing.
	UndoLines command.UndoLines
	// Action backs action.* (which also use Project and Thread to find a run's owner).
	// Nil works like Terminal.
	Action command.ActionBackend
	// Plugin backs plugin.* (the management verbs; a plugin's own commands come from the
	// plugin store). Nil works like Terminal.
	Plugin command.PluginBackend
	// PluginSurface backs plugin.check, plugin.act and plugin.open (which also uses Layout). Nil
	// works like Terminal.
	PluginSurface command.PluginSurfaceBackend
	// Data is what the commands of the reads (command.list, thread.list, …) read, as pages
	// read it. Nil makes those fail.
	Data command.DataBackend
	// PluginRegistry backs plugin.search, plugin.install (with Plugin for a folder that it
	// enables), plugin.update, plugin.uninstall, and plugin.new's copies. Nil works like Terminal.
	PluginRegistry command.PluginRegistryBackend
	// PluginScaffolder backs plugin.new from a template. Nil makes it fail with Unimplemented.
	PluginScaffolder command.PluginScaffolder
	// PullRequests backs pr.open's check (a nil one works like Terminal).
	PullRequests command.PullRequestChecksBackend
	// PullRequestRecords has what pr.goto's picker answers of the pull request picked.
	PullRequestRecords command.PullRequestRecords
	// Skills backs skill.* (skill.setup also uses Terminal, Project and Thread, skill.enable
	// Plugin for a plugin's skill). Nil
	// registers them failing with Unimplemented.
	Skills command.SkillBackend
	// Ember backs ember.*. Nil: ember.status and ember.task.list read empty, and the rest fail
	// with Unimplemented.
	Ember command.EmberBackend
	// Dictation backs dictation.*, DictationStatus their snapshot reads (nil: dictation
	// unavailable).
	Dictation       command.DictationBackend
	DictationStatus func() *v1.DictationSnapshot
	// Search backs search.* (the search dialog's history and agent search); SearchWait
	// lets search.start wait for its answer.
	Search     command.SearchServiceBackend
	SearchWait func(ctx context.Context, id string) (*v1.SearchEntry, error)
	// Memory backs memory.* (the app memory; add, remove and clear also use Thread and
	// Emitter: a change from a thread is checked and shown). Nil registers them failing with
	// Unimplemented.
	Memory command.MemoryBackend
	// Notification backs notification.* (the bell's notifications; act runs actions through
	// the registry's own verbs; a post about a thread also reads Layout). Nil registers them
	// failing with Unimplemented.
	Notification notification.Store
	// Themes backs the user-theme verbs (theme.list, open, save, delete) and the
	// user's themes in theme.list and the slot commands; nil: the catalog only.
	Themes command.ThemeBackend
	// ThemeReports is the GUI's contrast reports on the user's themes, for theme.save and
	// contrast check in theme.list; nil: they say nothing was checked.
	ThemeReports command.ThemeReports
	// ThemeShowing is the scheme the app's window shows now (the GUI's published theme),
	// for a system scheme in the theme verbs' output; nil: unknown.
	ThemeShowing func() (scheme string, ok bool)
	// Files reads a file as the File tab does (FilesystemService.ReadFile), for
	// file.open. Nil makes it fail with Unimplemented.
	Files command.FileReader
	// FileEdits checks a file the File tab is to edit (Filesystem.CheckEdit), for
	// file.open --edit. Nil makes it fail with Unimplemented.
	FileEdits command.FileEditChecker
	// FileWrites writes file.write's files (Filesystem.WriteAnywhere). Nil makes it fail with
	// Unimplemented.
	FileWrites command.FileWriter
	// FileShows lets a File tab's view read a file that pages may not, for file.show
	// (filegrant.Store). Nil makes it fail with Unimplemented.
	FileShows command.FileShower
	// Unsaved holds the user's unsaved text (file.edit, file.discard, file.unsaved, and file.write
	// without text), which app.restart and daemon.stop ask about. Nil holds none.
	Unsaved command.UnsavedTexts
	// FileExports writes page.export's file (Filesystem.ExportFile). Nil makes it fail with
	// Unimplemented.
	FileExports command.FileExporter
	// FileDiffs reads what differs in a checkout as the diff view does
	// (api.Project.CompareWorktree), for diff.open. Nil makes it fail with
	// Unimplemented.
	FileDiffs command.WorktreeComparer
	// Layout backs layout.get, space.*, pane.*, tab.*, thread.open and
	// thread.space.move (which also use Thread). Nil registers them failing with
	// Unimplemented. file.open, diff.open, mcp.open, pr.open, pr.dashboard.open, project.open and
	// terminal.open also open their tabs in it; nil: the classic window's intent alone.
	Layout layoutstore.Store
	// LayoutWhole is the layout as the window models it (layout.window). Nil: Unimplemented.
	LayoutWhole func() *v1.Layout
	// Sidebar is the windows' sidebar orders, which thread.next goes by. Nil: it refuses, as
	// with no window open.
	Sidebar command.SidebarOrders
	// SaveDialogs show the Mac's save dialog in the window in front, for file.write --save-as
	// (windowdialog.Dialogs). Nil: it refuses, as with no window open.
	SaveDialogs command.SaveDialogs
	// Dialogs show the app's dialog for an action in the window in front, for a call with ask, and
	// wait for what the user does there. Nil: such a call is told that no window can show it.
	Dialogs *windowdialog.Dialogs[command.DialogAnswer]
	// Questions are the plugins' questions to the user (dialog.show), one at a time in the window
	// in front, each waiting for a window as long as it takes.
	Questions *command.Questions
	// Pages backs page owner, consent and permission commands; nil registers them failing with
	// Unimplemented. PageShown records a page that page.open showed (ViewDeps.PageShown).
	Pages     command.PageBackend
	PageShown func(ctx context.Context, threadID, path string)
	// TakesSelfContained says whether a page may be a self-contained one (ViewDeps.TakesSelfContained).
	TakesSelfContained func(ctx context.Context, path string) (bool, error)
	// Artifacts backs artifact.*, thread.artifact.link and page.open, Attach what puts an artifact's
	// card or a visual in a conversation (internal/api's Thread). Nil: those fail with Unimplemented.
	Artifacts command.ArtifactBackend
	Attach    command.ArtifactAttacher
	// PageCheck backs page.check (internal/api's Page.CheckPage); nil registers it failing with
	// Unimplemented.
	PageCheck command.PageChecker
	// PagesRoot is the artifacts folder (ViewDeps.PagesRoot).
	PagesRoot string
	// PageInBrowser opens a page in the user's browser (ViewDeps.PageInBrowser), PageExport makes
	// one into one file for page.export; nil: those fail with Unimplemented.
	PageInBrowser func(ctx context.Context, path string) (url string, err error)
	PageExport    command.PageExporter
	// Composer holds what composer.stage puts in a thread's composer until a window takes it
	// (composer.take). Nil: they fail with Unimplemented.
	Composer *composer.Store
}

// Register registers every domain's commands into r.
func Register(r *command.Registry, d Deps) error {
	if d.Emitter == nil {
		return errors.New("register commands: Emitter is required")
	}
	if d.GitOps.NotGit == nil {
		d.GitOps.NotGit = d.NotGit
	}
	if d.GitOps.Link == nil {
		d.GitOps.Link = d.Thread
	}
	if d.NewProjects.NotGit == nil {
		d.NewProjects.NotGit = d.NotGit
	}
	if d.GitOps.Projects == nil && d.Project != nil {
		d.GitOps.Projects = d.Project
	}
	dialog := command.AddProjectDialog{Projects: d.Project, Workspaces: d.Workspace}
	r.SetDialogs(command.AppDialogs{Emitter: d.Emitter, Viewed: d.Presence.Viewed, Waits: d.Dialogs, Questions: d.Questions})
	r.SetData(d.Data)
	if d.UndoLines != nil {
		r.SetUndoLines(d.UndoLines)
	}
	err := errors.Join(
		command.RegisterUI(r, d.Emitter, command.WithTerminalTabs(d.Layout, d.Terminal)),
		command.RegisterTerminal(r, command.TerminalDeps{Terminal: d.Terminal, Project: d.Project, Thread: d.Thread, Workspace: d.Workspace, IsShell: d.IsShellTerminal, AwaitOutput: d.AwaitTerminalOutput, BracketedPaste: d.TerminalBracketedPaste, AtPrompt: d.TerminalAtPrompt, Layout: d.Layout}),
		command.RegisterRequest(r, d.Requests),
		command.RegisterUndo(r, d.Undos, plugin.CommandErrorCode),
		command.RegisterProject(r, d.Project, d.NotGit),
		command.RegisterProjectAdd(r, d.Project, d.Clone, dialog),
		command.RegisterDialogAnswers(r),
		command.RegisterDialogShow(r),
		command.RegisterPickerShow(r),
		command.RegisterProjectCleanup(r, command.ProjectCleanupDeps{Project: d.Project, GitOps: d.GitOps.Backend, NotGit: d.NotGit}),
		command.RegisterNewProjects(r, d.NewProjects),
		command.RegisterThreadLifecycle(r, d.Thread, d.Emitter, command.WithLayout(d.Layout), command.WithDeletedFiles(d.deletedWith)),
		command.RegisterThreadList(r, command.ThreadListDeps{Thread: d.Thread, Project: d.Project, Workspace: d.Workspace}),
		command.RegisterThread(r, d.Thread),
		command.RegisterMcp(r, d.Thread, d.Emitter, command.WithMcpLayout(d.Layout)),
		command.RegisterAgents(r, d.Thread, d.Emitter),
		command.RegisterGitOps(r, d.GitOps),
		command.RegisterPullRequest(r, d.Gh, d.Thread),
		command.RegisterPullRequestThreads(r, command.PullRequestThreadDeps{
			Gh: d.Gh, Project: d.Project, Thread: d.Thread, GitOps: d.GitOps.Backend, Emitter: d.Emitter, Clone: d.Clone,
		}),
		command.RegisterSettings(r, command.SettingsDeps{Settings: d.Settings, Layout: d.Layout, Settle: command.EmberSettle(d.Ember)}),
		command.RegisterBackdrops(r, d.Backdrops),
		command.RegisterTheme(r, command.ThemeDeps{Settings: d.Settings, Themes: d.Themes, Cards: d.Thread, Emitter: d.Emitter, Reports: d.ThemeReports, Showing: d.ThemeShowing}),
		command.RegisterThemeOpen(r, d.Emitter, d.Themes),
		command.RegisterApp(r, command.AppDeps{Update: d.Update, Thread: d.Thread, Restart: d.Restart, Stop: d.Stop, Daemon: d.Daemon, OpenWindow: d.OpenWindow, Unsaved: d.Unsaved}),
		command.RegisterView(r, command.ViewDeps{
			Emitter: d.Emitter, Thread: d.Thread, Checkouts: d.Thread, Viewed: d.Presence.Viewed, Files: d.Files, FileEdits: d.FileEdits, Diffs: d.FileDiffs,
			Projects: d.Project, PullRequests: d.PullRequests, PullRequestRecords: d.PullRequestRecords, Browser: browser(d.GitOps.Backend), GitHub: d.GitOps.GitHubCheck, Attach: d.Attach, Artifacts: d.Artifacts, Settings: d.Settings,
			Workspaces: d.Workspace, Layout: d.Layout, PageShown: d.PageShown, TakesSelfContained: d.TakesSelfContained, PagesRoot: d.PagesRoot,
			PageInBrowser: d.PageInBrowser,
		}),
		command.RegisterComposer(r, command.ComposerDeps{Emitter: d.Emitter, Thread: d.Thread, Attachments: d.Thread, Viewed: d.Presence.Viewed, Held: d.Composer}),
		command.RegisterPage(r, d.Pages),
		command.RegisterArtifact(r, command.ArtifactDeps{Artifacts: d.Artifacts, Thread: d.Thread}),
		command.RegisterPageCheck(r, d.PageCheck),
		command.RegisterFileWrite(r, command.FileWriteDeps{Files: d.FileWrites, Unsaved: d.Unsaved, Layout: d.Layout, Thread: d.Thread, Dialogs: d.SaveDialogs, Emitter: d.Emitter}),
		command.RegisterFileShow(r, d.FileShows),
		command.RegisterPageExport(r, command.PageExportDeps{Export: d.PageExport, Files: d.FileExports}),
		command.RegisterUsage(r),
		command.RegisterWorkspace(r, d.Workspace, folders(d.Project)),
		command.RegisterFileOpenIn(r, command.FileOpenInDeps{Desktop: d.GitOps.Backend, Workspace: d.Workspace, Settings: d.Settings, Reveal: d.Reveal}),
		command.RegisterAction(r, command.ActionDeps{Action: d.Action, Project: d.Project, Thread: d.Thread, Layout: d.Layout}),
		command.RegisterPlugin(r, d.Plugin),
		command.RegisterPluginSurface(r, d.PluginSurface, d.Layout),
		command.RegisterPluginRegistry(r, d.PluginRegistry, d.Plugin, d.Thread),
		command.RegisterPluginNew(r, d.PluginScaffolder, pluginCopier(d.PluginRegistry)),
		command.RegisterCommandList(r),
		command.RegisterPullRequestGet(r),
		command.RegisterPullRequestList(r),
		command.RegisterSkill(r, command.SkillDeps{Skills: d.Skills, Terminal: d.Terminal, Project: d.Project, Thread: d.Thread, Plugins: d.Plugin}),
		command.RegisterEmber(r, command.EmberDeps{Ember: d.Ember, Thread: d.Thread, Layout: d.Layout}),
		command.RegisterDictation(r, command.DictationDeps{Dictation: d.Dictation, Status: d.DictationStatus, Emitter: d.Emitter}),
		command.RegisterSearch(r, command.SearchDeps{Search: d.Search, Wait: d.SearchWait}),
		command.RegisterMemory(r, command.MemoryDeps{Memory: d.Memory, Threads: d.Thread, Emitter: d.Emitter}),
		command.RegisterNotification(r, command.NotificationDeps{Store: d.Notification, Layout: d.Layout, Emitter: d.Emitter}),
		command.RegisterLayout(r, command.LayoutDeps{Layout: d.Layout, Thread: d.Thread, Settings: d.Settings, Emitter: d.Emitter,
			Viewed: d.Presence.Viewed, Projects: d.Project, Workspaces: d.Workspace, Whole: d.LayoutWhole,
			Terminal: d.Terminal, IsShell: d.IsShellTerminal}),
		command.RegisterThreadNext(r, command.ThreadNextDeps{Orders: d.Sidebar, Layout: d.Layout, Thread: d.Thread, Emitter: d.Emitter}),
	)
	// Last: a read with a command of its own above keeps that one.
	return errors.Join(err, command.RegisterReads(r))
}

// folders is workspace.new --root's way to add a folder's repositories: none without projects.
func folders(p command.ProjectBackend) command.FolderBackend {
	if p == nil {
		return nil
	}
	return p
}

// browser is pr.open's way to GitHub: none without git operations.
func browser(b command.GitOpsBackend) command.PullRequestBrowser {
	if b == nil {
		return nil
	}
	return b
}

// deletedWith is Artifacts.DeletedWith, of none without artifacts.
func (d Deps) deletedWith(threads []string) []string {
	if d.Artifacts == nil {
		return nil
	}
	return d.Artifacts.DeletedWith(threads)
}

// pluginCopier is what copies a bundled plugin for plugin.new, when b can.
func pluginCopier(b command.PluginRegistryBackend) command.PluginCopyBackend {
	c, _ := b.(command.PluginCopyBackend)
	return c
}
