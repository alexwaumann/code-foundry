package daemontest

// The actions that no story of actions.go runs, and why (TestEveryActionIsListed).

// reason is why an action has no resource that it changes.
type reason string

const (
	// windows: it changes what the app's windows show, or where the user is in them. That is no
	// data of a service.
	windows reason = "windows"
	// outside: it opens, plays or makes something that the app does not keep.
	outside reason = "outside"
	// ends: it ends the daemon or the app, and the page's connection with it.
	ends reason = "ends"
	// private: no page may read what it changes.
	private reason = "private"
	// plugins: it runs a plugin's own command, whose work is the plugin's: what that changes of
	// the app goes through its calls to the host, each checked where it is made.
	plugins reason = "plugins"
)

// nothing are the actions that change no public data.
var nothing = map[reason]string{
	windows: `
		companion.focus
		composer.draft.clear composer.draft.discard composer.draft.label composer.draft.open composer.draft.start
		composer.history composer.new composer.stage
		file.find file.find.text file.search file.search.next file.search.previous
		page.find page.find.next page.find.previous
		pane.close pane.collapse pane.focus pane.focus.down pane.focus.left pane.focus.right pane.focus.up pane.fullscreen
		pane.move pane.move.down pane.move.left pane.move.right pane.move.up pane.resize pane.split
		plugin.open pr.goto search.open
		space.move space.new space.rename space.switch
		tab.close tab.close-others tab.closes-with-thread tab.focus tab.keep tab.move tab.next tab.previous tab.reopen
		terminal.cycle terminal.find terminal.find.next terminal.find.previous terminal.open
		theme.edit theme.pick
		thread.agent.open thread.agent.up thread.close thread.find thread.find.next thread.find.previous thread.finished.next
		thread.focus thread.goto thread.info thread.move.open thread.needs.next thread.next thread.open thread.previous
		thread.space.move
		ui.focus.project ui.notify ui.palette.open
		view.back view.forward view.help view.open.diff view.open.file view.open.gallery view.open.mcp view.open.page
		view.open.pr view.projects view.pullrequests view.settings view.thread-diff view.thread-info view.usage`,
	outside: `
		editor.open file.reveal notifications.test plugin.new pr.open settings.reveal url.open view.open.url
		workspace.open.editor workspace.reveal worktree.open.editor worktree.reveal`,
	ends: `app.relaunch app.restart daemon.restart`,
	private: `
		dictation.vocabulary.add dictation.vocabulary.edit dictation.vocabulary.remove
		page.trust.set page.update.dismiss plugin.act plugin.secrets.delete plugin.surface`,
	plugins: `plugin.menu.run`,
}

// elsewhere are the actions that change public data and cannot be run here.
var elsewhere = []covered{
	{"app.update app.update.check", "a release on GitHub",
		"update.get", "internal/store/update.TestCheckDownloadInstallRelaunch internal/pageop.TestAppWatches"},
	{"companion.open companion.detach terminal.detach-companion", "a tab of an installed plugin",
		"terminal.get terminal.list", "internal/daemon.TestCompanionLifecycle internal/command.TestDetachCompanion"},
	{"dictation.allow dictation.download dictation.download.cancel dictation.hold dictation.hold.pause dictation.hold.resume dictation.paste-last dictation.recent.open dictation.remove dictation.start dictation.stop dictation.toggle", "a microphone and a model of some hundred megabytes",
		"dictation.status", "internal/pageop.TestDictationWatch"},
	{"file.save", "a File tab, whose window saves the file",
		"file.stat git.changes thread.checkouts", "internal/store/project.TestWrittenFileIsShown"},
	{"plugin.browse plugin.install plugin.update", "a plugin registry",
		"plugin.browse plugin.get plugin.installs plugin.list", "internal/store/plugin.TestRegistryInstallUpdateUninstall internal/pageop.TestPluginInstalls"},
	{"thread.shell.stop", "a process that Claude has left running",
		"thread.get thread.list thread.transcript", "internal/store/thread.TestServerPortsAndStopThroughTheStream"},
}

// covered are actions that another test covers.
type covered struct {
	names   string // with spaces between them, like those below
	needs   string // what there is not in this test
	changes string // resources
	tests   string // "package.Test"
}
