package daemontest

// The actions that no story of actions.go runs, and why (TestEveryActionIsListed).

// reason is why an action has no resource that it changes.
type reason string

const (
	// windows: it changes what the app's windows show, or where the user is in them, which is no
	// data of a service. What layout.get gives of it, the window story's actions and those of the
	// others that open a tab hold the page to.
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
		diff.open dialog.show ember.open help.open picker.show
		composer.draft.clear composer.draft.discard composer.draft.label composer.draft.open composer.draft.start
		composer.history composer.open composer.stage composer.take
		file.goto
		mcp.open notification.toast.answer page.find page.find.next page.find.previous
		pane.fullscreen
		plugin.open pr.comment.pick pr.dashboard.open pr.goto pr.merge.pick pr.request-review.pick pr.review.pick
		terminal.cycle terminal.open
		thread.agent.up thread.diff thread.find thread.find.next thread.find.previous
		thread.goto thread.info thread.next thread.open thread.pr.link.pick
		project.open workspace.open workspace.instructions.edit
		thread.space.move
		app.open palette.open usage.open
		view.back view.find view.forward
		settings.open`,
	outside: `
		file.open-in pr.open url.open`,
	ends: `app.restart daemon.start daemon.stop`,
	private: `
		page.trust page.update.dismiss plugin.act plugin.secrets.delete plugin.check`,
	plugins: `plugin.menu.run`,
}

// elsewhere are the actions that change public data and cannot be run here.
var elsewhere = []covered{
	{"app.update", "a release on GitHub",
		"app.status", "internal/store/update.TestCheckDownloadInstallRelaunch internal/pageop.TestAppWatches"},
	{"terminal.detach-companion", "a tab of an installed plugin",
		"terminal.list", "internal/daemon.TestCompanionLifecycle internal/command.TestDetachCompanion"},
	{"dictation.allow dictation.hold-key dictation.model.download dictation.model.remove dictation.paste-last dictation.recent.open dictation.toggle", "a microphone and a model of some hundred megabytes",
		"dictation.status", "internal/pageop.TestDictationWatch"},
	{"dictation.vocabulary.add dictation.vocabulary.remove", "dictation turned on, which starts its engine",
		"dictation.vocabulary.list undo.list", "internal/pageop.TestDictationVocabularyWatch internal/store/dictation.TestRemoveTermUndo"},
	{"dictation.learn", "dictation turned on, which starts its engine, and a text that dictation wrote",
		"dictation.vocabulary.list undo.list", "internal/store/dictation.TestLearn internal/store/dictation.TestLearnIsOneUndo internal/store/dictation.TestUnlearn internal/pageop.TestDictationVocabularyWatch"},
	{"theme.report", "the app's window, the only caller it takes, and a user theme it resolved",
		"theme.list", "internal/command.TestThemeReport internal/pageop.TestThemeContrast"},
	{"file.edit file.discard", "the app's window or a plugin's view of a File tab, the only callers they take",
		"file.stat", "internal/pageop.TestFileStatSaysUnsaved internal/command.TestOthersCannotTouchUnsavedText internal/store/plugin.TestAViewHoldsTheTextOfItsFile"},
	{"file.show", "the app's window, the only caller it takes, and a plugin's view of a File tab whose file pages may not read",
		"file.stat", "internal/store/plugin.TestAShownFileIsItsTabsAlone internal/store/filegrant.TestShowGrantsThatTabAlone internal/command.TestFileShowIsTheWindows"},
	{"file.picked", "the app's window, which shows the Mac's save dialog: what the user picks there is where file.write --save-as writes",
		"file.stat", "internal/command.TestSaveAsWritesWhereTheUserPicked internal/command.TestOnlyTheWindowAnswers"},
	{"dialog.answered", "the app's window, which shows an action's dialog: what the user does there is what a caller's ask answers",
		"project.list workspace.list", "internal/command.TestAskAnswersWithWhatTheUserDid internal/command.TestOnlyTheWindowAnswersItsDialog"},
	{"plugin.search plugin.update", "a plugin registry",
		"plugin.list plugin.search", "internal/store/plugin.TestRegistryInstallUpdateUninstall"},
	{"thread.shell.stop", "a process that Claude has left running",
		"thread.list thread.read", "internal/store/thread.TestServerPortsAndStopThroughTheStream"},
	{"git.branch.restore", "a call from undo.run, the only caller it takes: the undo.run story after git.branch.delete runs it there",
		"git.branch.list", "internal/command.TestProjectBranchDeleteUndo internal/daemon/daemontest.TestActions"},
	{"workspace.restore", "a call from undo.run, the only caller it takes: the undo.run story after workspace.remove runs it there",
		"workspace.list", "internal/command.TestWorkspaceRemoveUndo internal/daemon/daemontest.TestActions"},
	{"project.restore", "a call from undo.run, the only caller it takes: the undo.run story after project.remove runs it there",
		"action.list project.list worktree.list", "internal/command.TestProjectRemoveUndo internal/daemon/daemontest.TestActions"},
}

// covered are actions that another test covers.
type covered struct {
	names   string // with spaces between them, like those below
	needs   string // what there is not in this test
	changes string // resources
	tests   string // "package.Test"
}
