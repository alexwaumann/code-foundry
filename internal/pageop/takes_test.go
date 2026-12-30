package pageop_test

import (
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/store/clone"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/newproject"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// takes is how long each action and navigation needs, from the limits of the work that it waits
// for, and why. needs 0: the usual pageapi.CallTime is enough. The work's own limits are named
// where they are constants, so that a longer one here fails the test.
var takes = map[string]struct {
	needs time.Duration
	why   string
}{
	"action.add":    {pageapi.UserWait, "with ask, the user's answer in the action editor"},
	"action.edit":   {pageapi.UserWait, "with ask, the user's answer in the action editor"},
	"action.remove": {0, "a record"},
	"action.run":    {time.Hour, "with wait, as long as the run, which has no limit: a page waits an hour, and the run goes on past that"},
	"action.stop":   {0, "SIGTERM, and SIGKILL 3 s later (action.DefaultKillGrace)"},

	"artifact.attach":      {0, "a record, and a card in the thread"},
	"artifact.delete":      {0, "a record and the artifact's own files"},
	"artifact.edit":        {0, "a record"},
	"artifact.open":        {0, "a tab"},
	"artifact.save":        {0, "a record"},
	"thread.artifact.link": {0, "a record"},

	"page.open":   {0, "a tab, or the user's browser"},
	"page.export": {0, "the page and what it loads read from disk, and one file written"},
	"ember.open":  {0, "a tab"},
	"app.open":    {0, "the window opens, or comes to the front"},

	// The update store gives a request to GitHub 30 s (sourceTimeout) and asks once more without
	// the token; installing a download is two renames, given a minute (applyTimeout).
	"app.update":  {3 * 2 * 30 * time.Second, "a check of GitHub's releases, and up to two more before the download starts; the download goes on after the call"},
	"app.restart": {time.Minute, "a download installed; the app restarts after the call"},
	"daemon.stop": {0, "the daemon stops after the call"},

	// A plugin stops in DefaultShutdownTimeout and DefaultKillGrace, starts in DefaultInitTimeout,
	// and a dev plugin's build is given DefaultDevBuildTimeout.
	"plugin.install":   {registry.IndexTimeout + registry.DownloadTimeout + plugin.DefaultInitTimeout, "the registry's index read and the package downloaded (a folder with watch is built instead, in less), then it starts"},
	"plugin.update":    {registry.IndexTimeout + registry.DownloadTimeout + plugin.DefaultShutdownTimeout + plugin.DefaultKillGrace + plugin.DefaultInitTimeout, "as plugin.install, then it starts afresh; without a name, one after another, past this"},
	"plugin.enable":    {plugin.DefaultDevBuildTimeout + plugin.DefaultInitTimeout, "a watched dev plugin is built, then it starts"},
	"plugin.restart":   {plugin.DefaultShutdownTimeout + plugin.DefaultKillGrace + plugin.DefaultDevBuildTimeout + plugin.DefaultInitTimeout, "it stops, a dev plugin whose last build failed is built again, and it starts"},
	"plugin.uninstall": {plugin.DefaultShutdownTimeout + plugin.DefaultKillGrace + 20*time.Second, "it stops, and its threads are archived together, given 20 s (ownedArchiveTimeout)"},

	"terminal.quick":  {command.DefaultRunWait, "a shell starts, and with run its first output is waited for"},
	"terminal.send":   {command.DefaultRunWait, "the shell's first output waited for, then the line typed"},
	"terminal.remove": {3*time.Second + time.Second, "SIGHUP, SIGKILL 3 s later (terminal's KillGrace), and the exit read"},

	"composer.open":  {0, "a tab"},
	"composer.stage": {0, "text in a composer"},
	"diff.open":      {0, "a tab"},
	"help.open":      {0, "a tab"},
	"usage.open":     {0, "a sheet"},
	"plugin.open":    {0, "a tab"},
	"url.open":       {0, "the browser opens it"},
	"file.open":      {0, "a tab"},
	"file.open-in":   {0, "another app opens it"},
	"file.goto":      {pageapi.UserWait, "with pick, the user's pick in Go to File; else a switcher in the window"},
	"terminal.new":   {0, "a shell starts"},
	"terminal.open":  {0, "a tab"},

	"file.discard": {0, "text in memory"},
	"file.edit":    {0, "text in memory"},
	"file.write":   {pageapi.UserWait, "with saveAs, the user's answer in the save dialog"},

	"git.fetch":         {gitops.DefaultTimeouts[operation.KindFetch] + gitops.SettleTimeout, "the operation, after those before it in the checkout"},
	"git.pull":          {gitops.DefaultTimeouts[operation.KindPull] + gitops.SettleTimeout, "the operation, after those before it in the checkout"},
	"git.push":          {gitops.DefaultTimeouts[operation.KindPush] + gitops.SettleTimeout, "the operation, after those before it in the checkout"},
	"pr.create":         {gitops.DefaultTimeouts[operation.KindPRCreate] + gitops.SettleTimeout, "the push and gh pr create, after those before them in the checkout"},
	"git.init":          {0, "git init and a first commit in a folder of the user's"},
	"git.branch.delete": {project.StartFetchTimeout + project.OriginDeleteTimeout, "a fetch of origin's branch, the pull requests on it moved, and a push that deletes it"},

	"pane.close":      {0, "the layout"},
	"pane.collapse":   {0, "the layout"},
	"pane.focus":      {0, "the layout"},
	"pane.fullscreen": {0, "the window"},
	"pane.move":       {0, "the layout"},
	"pane.resize":     {0, "the layout"},
	"space.focus":     {0, "the layout"},
	"space.move":      {0, "the layout"},
	"space.new":       {0, "the layout"},
	"space.remove":    {pageapi.UserWait, "with ask, the user's answer in the Remove Space dialog; else the layout"},
	"space.rename":    {0, "the layout"},
	"tab.close":       {0, "the layout"},
	"tab.focus":       {0, "the layout"},
	"tab.move":        {0, "the layout"},
	"tab.rename":      {0, "the layout"},
	"tab.reopen":      {0, "the layout"},

	"theme.delete":  {0, "a file in the themes folder"},
	"theme.open":    {0, "a tab"},
	"theme.restore": {0, "a file in the themes folder"},
	"theme.save":    {0, "a file in the themes folder"},
	"theme.set":     {0, "a setting"},

	"dictation.model.download":    {0, "the download runs after the call"},
	"dictation.model.remove":      {0, "a file"},
	"dictation.vocabulary.add":    {0, "a record"},
	"dictation.vocabulary.remove": {0, "a record"},
	"memory.add":                  {0, "a line in the memory file"},
	"memory.remove":               {0, "a line in the memory file"},
	"notification.dismiss":        {0, "a record"},
	"notification.post":           {0, "a record"},
	"notification.snooze":         {0, "a record"},
	"notification.withdraw":       {0, "a record"},
	"settings.open":               {0, "a tab"},
	"settings.reset":              {0, "the settings file"},
	"settings.set":                {0, "the settings file"},

	"mcp.open":      {0, "a tab"},
	"mcp.reconnect": {15*time.Second + 60*time.Second + 5*time.Second, "a stopped thread's Claude starts, reconnects the server and is asked how its servers are"},

	// A search lives up to its start, the question's send and search.WallTime; it goes on
	// without the caller.
	"search.start":   {30*time.Second + 30*time.Second + search.WallTime, "with wait, the search to its end"},
	"search.stop":    {0, "the search is asked to wrap up"},
	"search.remove":  {0, "a record"},
	"search.promote": {0, "a thread made from the search's: it starts after the call"},

	// A change in the marketplace is a claude call and the re-read's two.
	"skill.enable":    {3 * skill.DefaultClaudeTimeout, "claude plugin enable, or a skill moved, then read again"},
	"skill.install":   {3 * skill.DefaultClaudeTimeout, "claude plugin install, or a skill copied, then read again"},
	"skill.uninstall": {3 * skill.DefaultClaudeTimeout, "claude plugin uninstall, or a skill deleted, then read again"},
	"skill.update":    {3 * skill.DefaultClaudeTimeout, "claude plugin update, or a skill copied again, then read again; without a name, one after another, past this"},
	"skill.setup":     {0, "a terminal tab: the script runs after the call"},

	"plugin.menu.run": {600 * time.Second, "a plugin's command, whose manifest gives it at most 600 s (pluginsdk.CommandSpec.TimeoutSeconds)"},

	// A change on GitHub is a request or two of the store's, after those before it.
	"pr.auto-merge":      {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.checkbox":        {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.close":           {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.comment":         {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.draft":           {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.merge":           {pageapi.UserWait, "with ask, the user's answer in the merge dialog; else a change on GitHub"},
	"pr.request-review":  {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.revert":          {2 * gh.DefaultCallTimeout, "a change on GitHub"},
	"pr.review":          {pageapi.UserWait, "with ask, the user's answer in the review dialog; else a change on GitHub"},
	"pr.dashboard.open":  {0, "a tab"},
	"pr.goto":            {pageapi.UserWait, "with pick, the user's pick in Go to Pull Request; else a switcher in the window"},
	"pr.open":            {0, "a tab"},
	"pr.task":            {pageapi.UserWait, "the user's answer in its dialog, which a page always asks for"},
	"thread.pr.link":     {pageapi.UserWait, "with ask, the user's pick in the Link to thread dialog; else a record"},
	"project.add":        {clone.DefaultTimeout + 30*time.Second, "a clone, then the project is registered"},
	"project.publish":    {newproject.DefaultPublishTimeout + 30*time.Second, "gh repo create, then the project is read again"},
	"project.delete":     {0, "a record, and a folder of a new project's deleted"},
	"project.edit":       {0, "a record"},
	"project.new":        {0, "a folder, git init and a first commit"},
	"project.open":       {0, "a tab"},
	"project.remove":     {0, "a record"},
	"project.rename":     {0, "a record"},
	"worktree.new":       {project.WorktreeTimeout, "a fetch and git worktree add"},
	"worktree.delete":    {project.WorktreeTimeout, "git worktree remove, which deletes the checkout's files"},
	"worktree.cleanup":   {gitops.DefaultTimeouts[operation.KindFetch] + project.WorktreeTimeout, "a fetch, then each checkout as worktree.delete: past the first, the rest stay"},
	"thread.project.add": {project.WorktreeTimeout, "the thread's checkout of the project, as worktree.new"},

	"workspace.edit":   {0, "a record"},
	"workspace.new":    {pageapi.UserWait, "with ask, the user's answer in the New Workspace dialog; else a record"},
	"workspace.remove": {0, "a record and the workspace's own folder"},
	"workspace.rename": {0, "a record"},

	// thread.Options: Claude gets CloseTimeout (10 s) to end by itself, StartTimeout (15 s) to
	// start, ControlTimeout (10 s) for each request, and SendTimeout (30 s) to take a message;
	// a name gets NamingTimeout (20 s).
	"thread.send":           {15*time.Second + 30*time.Second, "a stopped thread's Claude starts, then takes the message"},
	"thread.compact":        {15*time.Second + 30*time.Second, "as thread.send"},
	"thread.restart":        {10*time.Second + 2*time.Second + 15*time.Second, "Claude ends, or is stopped, and starts again"},
	"thread.archive":        {10*time.Second + 2*time.Second, "Claude ends, or is stopped 2 s after SIGTERM"},
	"thread.remove":         {10*time.Second + 2*time.Second, "Claude ends, or is stopped 2 s after SIGTERM; its strays get SIGKILL after the call"},
	"thread.project.remove": {0, "a record: the checkout stays"},
	"thread.interrupt":      {10*time.Second + 10*time.Second, "a queued message given back, and the interrupt"},
	"thread.respond":        {10*time.Second + 30*time.Second, "a queued message given back, and the answer taken"},
	"thread.edit":           {4 * 10 * time.Second, "the model and the permissions, and their undo when one fails"},
	"thread.rename":         {20 * time.Second, "with auto, the model names it"},
	"thread.ask":            {0, "a wake, sent after the call"},
	"thread.report":         {0, "a record and a wake, sent after the call"},
	"thread.pass-up":        {0, "a record and a wake"},
	"thread.fork":           {0, "a record: the fork starts after the call"},
	"thread.goto":           {pageapi.UserWait, "with pick, the user's pick in Go to Thread; else a switcher in the window"},
	"thread.message.cancel": {0, "one request to Claude, of 10 s"},
	"thread.move":           {pageapi.UserWait, "with ask, the user's pick in the move picker; else a record: the thread moves after the call"},
	"thread.new":            {0, "a record: the thread's setup runs after the call"},
	"thread.next":           {0, "the window"},
	"thread.open":           {0, "a tab"},
	"thread.pin":            {0, "a record"},
	"thread.shell.stop":     {0, "SIGTERM, and SIGKILL 2 s later"},
	"thread.snooze":         {pageapi.UserWait, "with ask, the user's answer in the Snooze dialog; else a record: a snoozed thread's Claude stays"},
	"thread.space.move":     {0, "the layout"},
	"thread.subscribe":      {0, "a record"},
	"thread.unread":         {0, "a record"},
	"thread.unsubscribe":    {0, "a record"},
	"thread.visual.add":     {0, "a file of the thread's"},
}

// Every action and navigation says how long a page's call of it may take (pageapi.Operation.Takes):
// longer than the usual pageapi.CallTime where its work is given longer, so that the page is not
// told that it ended while it goes on, and no longer than its work where that is quick, so that
// a call that hangs ends.
func TestEveryActionSaysHowLongItTakes(t *testing.T) {
	seen := map[string]bool{}
	for _, op := range pageapi.Operations() {
		if op.Kind == pageapi.Read {
			continue
		}
		seen[op.Name] = true
		want, ok := takes[op.Name]
		switch {
		case !ok:
			t.Errorf("%s: say in takes (internal/pageop/takes_test.go) how long its work may take and why; if that is more than %v, declare it as the command's Page.Takes (or with takes in pluginsdk/pageapi)",
				op.Name, pageapi.CallTime)
		case want.why == "":
			t.Errorf("%s: say in takes why it takes %v", op.Name, want.needs)
		case want.needs <= pageapi.CallTime && op.Takes() != 0:
			t.Errorf("%s takes %v, and its work needs %v: the usual %v is enough, so leave Takes out", op.Name, op.Takes(), want.needs, pageapi.CallTime)
		case want.needs > pageapi.CallTime && op.Takes() < want.needs:
			t.Errorf("%s takes %v, and its work is given %v (%s): declare at least that as its Page.Takes, so that a page waits for it", op.Name, op.Takes(), want.needs, want.why)
		}
	}
	for name := range takes {
		if !seen[name] {
			t.Errorf("takes has %s, which is no action or navigation: take it out", name)
		}
	}
}

// A command with a dialog in the app (command.Command.Dialog) waits with ask for the user's
// answer there, up to pageapi.UserWait: a page's call of it is given that long, so that the
// page is not told that it ended while the user is still at the dialog.
func TestAskWaitsForTheUser(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	for _, c := range reg.Declared() {
		op, ok := pageapi.Lookup(c.Name)
		if c.Dialog == nil || !ok {
			continue
		}
		if op.Takes() < pageapi.UserWait {
			t.Errorf("%s takes %v, and with ask it waits up to %v for the user's answer in %s: declare at least that as its Page.Takes (or with takes in pluginsdk/pageapi), and say so in takes",
				c.Name, op.Takes(), pageapi.UserWait, c.Dialog.Name)
		}
	}
}
