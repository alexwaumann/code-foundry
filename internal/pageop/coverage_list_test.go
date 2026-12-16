package pageop_test

// What has a public resource, and why the rest has none (TestEveryReadIsPublic). A name stands
// in one of these lists, and in one only.

// reason is why a read is not public.
type reason string

const (
	// secret: it would give away a token, a password or a key.
	secret reason = "secret"
	// windowState: how the app's windows are, or what they are to do. It is no data of a service.
	windowState reason = "window state"
	// plumbing: how the app, its pages and its host talk to the daemon. What goes through it is
	// public, or the caller's own.
	plumbing reason = "plumbing"
)

var listed = lists{covered: covered, same: same, changes: changes, private: private, pending: pending}

// inParts are the streams that are one answer, piece by piece, and no news of a change.
var inParts = []string{"rpc Filesystem.SearchText"}

// covered is what public resources give, all of it, by the resources that do.
var covered = map[string][]string{
	"rpc Gh.GetBranchPullRequests":         {"pr.branch"},
	"rpc Gh.GetBranchesPullRequests":       {"pr.branch"},
	"rpc Gh.GetDashboard":                  {"pr.dashboard"},
	"rpc Gh.GetPullRequest":                {"pr.checks", "pr.summary"},
	"rpc Gh.GetPullRequestDetail":          {"pr.detail"},
	"rpc Gh.GetPullRequestDiff":            {"pr.diff"}, // the patch between two commits is always the same
	"rpc Gh.GetPullRequestFile":            {"pr.file", "pr.image"},
	"rpc Gh.GetRepoActivity":               {"repo.activity"},
	"rpc Gh.GetViewer":                     {"pr.viewer"},
	"rpc Gh.ListReviewerCandidates":        {"pr.reviewers"},
	"rpc Filesystem.ReadFile":              {"file.read", "file.stat"},
	"rpc Project.CompareWorktree":          {"git.compare"},
	"rpc Project.GetCompareCommit":         {"git.commit"},
	"rpc Project.GetWorktreeCompareFile":   {"git.file"},
	"rpc Project.ListCompareCommits":       {"git.log"},
	"rpc Project.Get":                      {"project.get"},
	"rpc Project.GetWorktreeDetail":        {"git.changes", "git.compare"}, // the branch's files with their lines are a comparison
	"rpc Project.InspectFolder":            {"project.inspect"},
	"rpc Project.List":                     {"project.list", "git.worktrees"},
	"rpc Project.ListPublishOwners":        {"project.publish-owners"},
	"rpc Project.ListRefs":                 {"git.refs"},
	"rpc Project.Watch":                    {"project.list", "project.get", "git.worktrees", "git.worktree", "git.changes"},
	"rpc Workspace.List":                   {"workspace.list", "workspace.get"},
	"rpc Project.LookupGitHub":             {"repo.get"},
	"rpc Project.SearchGitHub":             {"repo.search"},
	"rpc Dictation.Session":                {"dictation.session"},
	"rpc Dictation.Watch":                  {"dictation.status"},
	"rpc Ember.GetVersion":                 {"ember.task.version"},
	"rpc Ember.GetVersionFile":             {"ember.task.version.file"},
	"rpc Ember.ListVersions":               {"ember.task.versions"},
	"rpc Ember.WatchBoard":                 {"ember.board", "ember.request.list", "ember.followup.list", "ember.status"},
	"rpc Filesystem.InferFiles":            {"file.infer"},
	"rpc Filesystem.ListDirectories":       {"file.directories"},
	"rpc Filesystem.ListSkills":            {"checkout.skills"},
	"rpc Filesystem.SearchFiles":           {"file.search"},
	"rpc Filesystem.SearchText":            {"file.search.text"},
	"rpc Filesystem.SuggestIncludeIgnored": {"file.ignored"},
	"rpc Filesystem.ViewableFiles":         {"file.stat"},
	"rpc Memory.Get":                       {"memory.get"},
	"rpc Search.Get":                       {"search.get"},
	"rpc Search.ListRecent":                {"search.recent"},
	"rpc Search.Watch":                     {"search.get"},
	"rpc Search.WatchRecent":               {"search.recent"},
	"rpc Thread.BuiltinSlashCommands":      {"thread.commands.builtin"},
	"rpc Thread.CheckPlacement":            {"thread.placement"},
	"rpc Thread.Checkouts":                 {"thread.checkouts"},
	"rpc Thread.Get":                       {"thread.get"},
	"rpc Thread.List":                      {"thread.list", "thread.removed", "thread.usage"},
	"rpc Thread.ListItems":                 {"thread.transcript", "thread.item", "thread.pending"},
	"rpc Thread.ListPrompts":               {"thread.prompts"},
	"rpc Thread.ListSubscriptions":         {"thread.subscriptions"},
	"rpc Thread.McpStatus":                 {"thread.mcp"},
	"rpc Thread.PullRequestOwner":          {"thread.pull-request-owner"},
	"rpc Thread.ReadAttachment":            {"thread.attachment"},
	"rpc Thread.Search":                    {"thread.search"},
	"rpc Thread.SlashCommands":             {"thread.commands"},
	"rpc Thread.SnoozeEvents":              {"thread.snooze-events"},
	"rpc Thread.Wait":                      {"thread.get", "thread.pending", "thread.transcript"}, // it ends at what a watch of these tells
	"rpc Thread.WatchThread":               {"thread.transcript", "thread.agents", "thread.mcp", "thread.commands", "thread.subscriptions"},
	"rpc Action.GetRun":                    {"action.run.get", "action.run.output"},
	"rpc Action.LastRun":                   {"action.last"},
	"rpc Action.List":                      {"action.list", "action.runs"},
	"rpc Action.WaitRun":                   {"action.run.get", "action.run.output"},
	"rpc GitOps.ListAppIcons":              {"editor.icon"},
	"rpc GitOps.ListEditorApps":            {"editor.list"},
	"rpc Terminal.Attach":                  {"terminal.text", "terminal.get"}, // the escape codes are for an emulator: these say what they show
	"rpc Terminal.Get":                     {"terminal.get"},
	"rpc Terminal.List":                    {"terminal.list"},

	"topic action.Event":                 {"action.list", "action.last", "action.runs"},
	"topic action.RunOutput":             {"action.run.output"},
	"topic gh.BranchPullRequestsUpdated": {"pr.branch"},
	"topic gh.DashboardUpdated":          {"pr.dashboard"},
	"topic gh.Polled":                    {"pr.dashboard"},
	// What was asked of a review is in reviewRequests, and of the user in the dashboard's
	// reviewRequested. Each other change it names is a field whose value before the watcher has,
	// and one that appeared is a row that was not there.
	"topic gh.PullRequestChanged":       {"pr.summary", "pr.dashboard", "pr.branch"},
	"topic gh.PullRequestDetailUpdated": {"pr.detail"},
	"topic gh.PullRequestUpdated":       {"pr.summary", "pr.checks"},
	"topic gh.RepoActivityUpdated":      {"repo.activity"},
	"topic gh.ViewerUpdated":            {"pr.viewer"},
	"topic project.CheckoutChanged":     {"git.changes", "git.refs"},
	"topic project.GitStatusChanged":    {"git.worktrees", "git.worktree"},
	"topic project.Event":               {"project.list", "project.get", "git.worktrees", "git.worktree", "git.changes"},
	"topic workspace.Event":             {"workspace.list", "workspace.get"},
	"topic operation.Event":             {"git.operations"}, // it also says what the app opened in an editor, Finder or the browser, of which nothing is left to tell
	"topic operation.OutputChanged":     {"git.operation.output"},
	"topic dictation.Changed":           {"dictation.status"},
	"topic dictation.SessionEvent":      {"dictation.session"},
	"topic ember.Changed":               {"ember.board", "ember.request.list", "ember.followup.list", "ember.status"},
	"topic memory.Event":                {"memory.get"},
	"topic search.Activity":             {"search.activity"},
	"topic search.Changed":              {"search.get", "search.recent"},
	"topic thread.Event":                {"thread.list", "thread.get", "thread.agents", "thread.usage", "thread.removed"},
	"topic thread.SubscriptionsChanged": {"thread.subscriptions"},
	"topic thread.ThreadEvent":          {"thread.transcript", "thread.pending", "thread.mcp", "thread.commands"},
	"topic terminal.TerminalRemoved":    {"terminal.list", "terminal.get"},
	"topic terminal.TerminalUpdated":    {"terminal.list", "terminal.get"},
	"topic terminal.TextChanged":        {"terminal.text"},

	"verb ember.archive.list":     {"ember.archive.list"},
	"verb ember.archive.read":     {"ember.archive.read"},
	"verb ember.memory.list":      {"ember.memory.list"},
	"verb ember.recall":           {"ember.recall"},
	"verb ember.request.messages": {"ember.request.messages"},
	"verb ember.reset.review":     {"ember.reset.review"},
	"verb ember.status":           {"ember.status"},
}

// pending is what is to be public and has no resource that gives all of it, by the step of that
// work that adds it, with what is missing. The fields that a resource is still to get are in
// records. A step moves its entries to covered, and the last one takes away pending, here and in
// lists, and lacks from record. There is no new entry to add: what is new comes with its
// resource.
var pending = map[int]map[string]string{
	// Everything else.
	15: {
		"rpc Health.Version":         "which version runs",
		"rpc Notification.List":      "the bell's notifications",
		"rpc Plugin.Browse":          "the plugins of the registries",
		"rpc Plugin.Environment":     "what plugins add to new threads, with the names of variables and never their values",
		"rpc Plugin.FollowLogs":      "as Plugin.Logs",
		"rpc Plugin.List":            "the installed plugins and how each runs",
		"rpc Plugin.Logs":            "a plugin's log",
		"rpc Settings.Get":           "the settings",
		"rpc Settings.GetSchema":     "what settings there are",
		"rpc Settings.ListBackdrops": "the user's backdrop images",
		"rpc Settings.ReadBackdrop":  "one of them",
		"rpc Skill.Installed":        "the installed skills",
		"rpc Skill.Registries":       "the marketplaces",
		"rpc Skill.Search":           "a search of the marketplaces",
		"rpc Update.Get":             "whether there is a newer version",
		"rpc Update.Watch":           "as Update.Get",
		"topic notification.Event":   "as Notification.List",
		"topic plugin.Event":         "as Plugin.List",
		"topic settings.Changed":     "as Settings.Get",
		"topic skill.Event":          "as Skill.Installed",
		"topic update.Event":         "as Update.Get",
		"topic usertheme.Changed":    "the user's color themes",
		"verb daemon.capabilities":   "what Code Foundry can do, by group",
		"verb plugin.removals":       "the calls of the plugin SDK that are on their way out",
		"verb plugin.wakes":          "the events of plugins that a thread can wait for",
		"verb settings.path":         "where the settings file is",
		"verb theme.check":           "which colors of a theme are hard to read",
		"verb theme.list":            "the color themes, the app's own too",
		"verb theme.show":            "one theme's colors",
		"verb usage.show":            "the tokens used and what they cost",
	},
}

// records are the messages that a resource gives field by field, so that a field which the
// daemon tells and the resource does not cannot go unnoticed (TestEveryFieldIsPublic). A field
// that is not here has its own name in the resource.
var records = map[string]record{
	"Action":          {resource: "action.list", at: "actions"},
	"ActionRunRecord": {resource: "action.list", at: "actions.lastRun"},
	"ActionRun": {
		resource: "action.run.get",
		as:       map[string]string{"output": "action.run.output text", "outputTruncated": "action.run.output first"},
	},
	"Terminal": {
		resource: "terminal.get",
		without: map[string]string{
			"foreground":  "a command line, whose arguments can hold a secret. busy says that there is one",
			"lastCommand": "as foreground",
		},
	},
	"GitOp": {
		resource: "git.operation.get",
		as:       map[string]string{"output": "git.operation.output text"},
		without:  map[string]string{"durationMs": "from startedAt to finishedAt"},
	},
	"EditorApp": {resource: "editor.list", at: "editors"},
	"AppIcon": {
		resource: "editor.icon",
		as:       map[string]string{"png": "contents"},
		without:  map[string]string{"bundleId": "the app that was asked for"},
	},
	"PullRequest":         {resource: "pr.summary"},
	"DefaultBranchStatus": {resource: "repo.activity", at: "defaultBranch"},
	"GitHubRepository":    {resource: "repo.get"},
	"Project": {
		resource: "project.list", at: "projects",
		as: map[string]string{"remotes": "git.worktrees remotes", "worktrees": "git.worktrees worktrees"},
	},
	"Worktree": {
		resource: "git.worktrees", at: "worktrees",
		as:      map[string]string{"isMain": "main", "landed": "status.base.landed", "mergedClean": "cleanup.removable", "cleanupReason": "cleanup.reason"},
		without: map[string]string{"projectId": "the project that was asked for", "detached": "it has no branch"},
	},
	"GitStatus": {
		resource: "git.worktrees", at: "worktrees",
		as: map[string]string{
			"staged": "status.staged", "modified": "status.modified", "untracked": "status.untracked", "conflicted": "status.conflicted",
			"upstream": "status.upstream.name", "ahead": "status.upstream.ahead", "behind": "status.upstream.behind",
			"baseRef": "status.base.name", "baseAhead": "status.base.ahead", "baseBehind": "status.base.behind",
			"operation": "status.operation.kind", "operationStep": "status.operation.step", "operationTotal": "status.operation.total", "operationBranch": "status.operation.branch",
			"refreshedAt": "readAt",
		},
		without: map[string]string{"dirty": "one of the four counts is not 0"},
	},
	"Workspace": {resource: "workspace.list", at: "workspaces"},
	// thread.list has the same record.
	"Thread": {
		resource: "thread.get",
		as: map[string]string{
			"checkoutPaths": "checkouts", "depth": "thread.list depths", "kind": "residentName", "autoSavedAfter": "autoSavedAfterSeconds",
			"reportStatus": "report.status", "reportSummary": "report.summary", "reportData": "report.data", "reportAt": "report.at", "reportStale": "report.stale",
			"backgroundAgentsRunning": "background.agentCount", "backgroundShellsRunning": "background.shellCount",
			"backgroundShells": "background.shells", "backgroundWakePending": "background.wakePending",
			"pending": "thread.pending requests", "agentRuns": "thread.agents agents", "usage": "thread.usage buckets",
		},
		without: map[string]string{
			"isCaller":    "about the one who asks, not the thread",
			"flags":       "always empty: the bell's notifications took their place",
			"seedPending": "a step of starting over that ends with the next message. reseedPending says that a thread is to be started over",
		},
	},
	"ThreadSetup":       {resource: "thread.get", at: "setup"},
	"ThreadSetupStep":   {resource: "thread.get", at: "setup.steps"},
	"ThreadSnoozeEvent": {resource: "thread.get", at: "snoozeEvent"},
	"ThreadMove":        {resource: "thread.get", at: "pendingMove"},
	"ApiRetry":          {resource: "thread.get", at: "retry"},
	"BackgroundShell":   {resource: "thread.get", at: "background.shells"},
	"LinkedPullRequest": {resource: "thread.get", at: "linkedPullRequests", as: map[string]string{"slug": "repo"}},
	"RemovedThread": {
		resource: "thread.removed", at: "threads",
		as: map[string]string{"reportStatus": "report.status", "reportSummary": "report.summary", "reportData": "report.data", "reportAt": "report.at"},
	},
	"FileMatch":             {resource: "file.search", at: "matches"},
	"TextFileMatch":         {resource: "file.search.text", at: "files"},
	"TextLineMatch":         {resource: "file.search.text", at: "files.lines"},
	"EmberStatus":           {resource: "ember.status"},
	"EmberTask":             {resource: "ember.task"},
	"EmberTaskThread":       {resource: "ember.task", at: "thread"},
	"EmberRequest":          {resource: "ember.request.list", at: "requests"},
	"EmberTimer":            {resource: "ember.board", at: "timers"},
	"EmberVersion":          {resource: "ember.task.versions", at: "versions", as: map[string]string{"updatedAtMs": "updatedAt"}},
	"EmberFollowUp":         {resource: "ember.followup.list", at: "followUps"},
	"EmberFollowUpProposal": {resource: "ember.followup.list", at: "proposals"},
	"DictationSnapshot": {
		resource: "dictation.status",
		without: map[string]string{
			"anywhere": "a setting", "holdKey": "a setting", "sounds": "a setting", "soundVolume": "a setting", "otherAudio": "a setting", "microphone": "a setting", "avoidBluetooth": "a setting",
			"composerTarget": "which field of the app's window has the keyboard", "fieldTarget": "as composerTarget",
			"heartbeat": "keeps the app's stream open",
		},
	},
	"DictationModel":   {resource: "dictation.status", at: "model"},
	"DictationSession": {resource: "dictation.status", at: "session"},
	"MemorySnapshot":   {resource: "memory.get", without: map[string]string{"version": "counts the changes, for a client that joins a read with a stream"}},
	"MemoryEntry":      {resource: "memory.get", at: "entries", as: map[string]string{"created": "createdAt"}},
	"SearchEntry":      {resource: "search.get", without: map[string]string{"version": "counts the changes, for a client that joins a read with a stream"}},
	"AgentSearchHit":   {resource: "search.get", at: "hits"},
	"AgentSearchStep":  {resource: "search.get", at: "steps"},
	"SearchActivity":   {resource: "search.activity"},
	"UsageBucket":      {resource: "thread.usage", at: "buckets"},
	"ThreadAgentRun": {
		resource: "thread.agents", at: "agents",
		as: map[string]string{"totalTokens": "contextTokens"},
	},
	"ThreadSubscription": {resource: "thread.subscriptions", at: "subscriptions"},
	"SlashCommand":       {resource: "thread.commands", at: "commands"},
	"McpServer":          {resource: "thread.mcp", at: "servers"},
	"McpTool":            {resource: "thread.mcp", at: "servers.tools"},
	"SentPrompt":         {resource: "thread.prompts", at: "prompts"},
	"SearchThreadName":   {resource: "thread.search", at: "threads"},
	"SearchThreadGroup":  {resource: "thread.search", at: "groups"},
	"SearchHit": {
		resource: "thread.search", at: "groups.hits",
		without: map[string]string{"threadId": "the group's"},
	},
	"ThreadCheckout": {
		resource: "thread.checkouts", at: "checkouts",
		as: map[string]string{
			"branch": "worktree.branch", "head": "worktree.head", "isMain": "worktree.main", "status": "worktree.status", "current": "worktree.state",
		},
		without: map[string]string{"detached": "it has no branch"},
	},
	"MemberPlacement": {resource: "thread.placement", at: "projects"},
	// A kind of item has its text in the item's, and the rest in one object.
	"ThreadItem": {
		resource: "thread.transcript", at: "items",
		as: map[string]string{
			"userMessage": "message", "assistantText": "text", "thinking": "text", "toolCall": "tool", "permission": "request", "question": "request", "turnEnd": "turn",
			"error": "text", "commandOutput": "text",
		},
		without: map[string]string{"placedAfter": "the items come in that order"},
	},
	"UserMessageItem": {
		resource: "thread.transcript", at: "items.message",
		as:      map[string]string{"text": "thread.transcript items.text", "wakeJson": "wake"},
		without: map[string]string{"queued": "delivery says it"},
	},
	"AssistantTextItem": {resource: "thread.transcript", at: "items"},
	"ToolCallItem":      {resource: "thread.item", at: "tool", as: map[string]string{"inputJson": "input", "resultJson": "result"}},
	"ThreadRequestItem": {
		resource: "thread.item", at: "request",
		as: map[string]string{"toolName": "tool", "inputJson": "input", "suggestionsJson": "allowForSession"},
	},
	"PassedUpQuestion": {resource: "thread.item", at: "request.passedUp", as: map[string]string{"fromThreadId": "threadId", "fromName": "name"}},
	"TurnEndItem": {
		resource: "thread.item", at: "turn",
		as: map[string]string{
			"costUsd": "sessionCostUsd", "turnCostUsd": "costUsd",
			"inputTokens": "usage.input", "outputTokens": "usage.output", "cacheReadTokens": "usage.cacheRead", "cacheWriteTokens": "usage.cacheWrite",
		},
	},
	"CompactionItem":    {resource: "thread.item", at: "compaction", as: map[string]string{"preTokens": "before", "postTokens": "after", "summary": "thread.item text"}},
	"NoteItem":          {resource: "thread.item", at: "note", as: map[string]string{"text": "thread.item text"}},
	"ThreadMessageSent": {resource: "thread.item", at: "note.sent"},
	"HtmlItem":          {resource: "thread.item", at: "html"},
	"ThemeItem":         {resource: "thread.item", at: "theme", as: map[string]string{"theme": "id"}},
}

// private is what stays out for good.
var private = map[reason]map[string]string{
	secret: {
		"rpc Plugin.ListSecretShares": "which plugin may use another's secret, for the user alone to see and decide",
		"rpc Plugin.ListSecrets":      "the plugins' keys in the Keychain. A plugin has its own from the SDK",
		"verb plugin.secrets.list":    "as Plugin.ListSecrets",
	},
	windowState: {
		"rpc Layout.Get":                      "the windows' spaces, panes and tabs",
		"rpc Ui.GetTheme":                     "the colors a window shows. A page has them from its theme",
		"rpc Ui.WatchIntents":                 "what the windows are to do",
		"rpc Ui.WatchShots":                   "the pictures the app is to take",
		"topic command.IntentEvent":           "what the windows are to do",
		"topic layout.Event":                  "as Layout.Get",
		"topic update.RelaunchRequested":      "tells the windows to open again",
		"topic update.RestartRequested":       "tells the windows that the daemon restarts",
		"verb layout.show":                    "as Layout.Get",
		"verb layout.threads-open-as.preview": "which tabs a setting would close",
		"verb space.list":                     "as Layout.Get",
		"verb tab.list":                       "as Layout.Get",
		"verb ui.presence":                    "whether a window has the focus",
	},
	plumbing: {
		"rpc Command.List":                  "what a client can invoke. `code-foundry help` prints it",
		"rpc Data.Watch":                    "how the command line watches a resource",
		"rpc Event.Watch":                   "the app's one stream of what the topics here say",
		"rpc Filesystem.PreviewFile":        "an address for the app's viewer. A page has file.url, and file.read gives the bytes",
		"rpc Filesystem.StreamFile":         "as Filesystem.PreviewFile, for video and audio",
		"rpc Health.Ping":                   "whether the daemon answers",
		"rpc Page.CheckPage":                "draws a page once to see whether it works",
		"rpc Page.GetPage":                  "whether the app trusts a page, which the page does not decide",
		"rpc Page.HoldArtifact":             "keeps a page's grants while a window shows it",
		"rpc Page.PageStorage":              "what a page keeps for itself: cf.storage",
		"rpc Page.ProxyFetch":               "a page's own request: cf.fetch",
		"rpc Page.ReadArtifactResource":     "how a page reads a resource",
		"rpc Page.WatchArtifactEvents":      "how a page follows events",
		"rpc Page.WatchArtifactResource":    "how a page watches a resource",
		"rpc Page.WatchArtifactResources":   "how a page watches resources",
		"rpc Plugin.ChangePageWatches":      "starts and ends those watches",
		"rpc Plugin.GetFrontendSnapshot":    "as Plugin.WatchFrontendEvents, for a picture of a page",
		"rpc Plugin.GetSurface":             "what a plugin itself draws",
		"rpc Plugin.PagePreferences":        "what a plugin's page keeps for itself: its preferences",
		"rpc Plugin.ProxyFetch":             "a plugin page's own request",
		"rpc Plugin.ShotSurface":            "a picture of what a plugin draws",
		"rpc Plugin.WatchFrontendEvents":    "how a plugin's page follows events",
		"rpc Plugin.WatchFrontendResource":  "how a plugin's page watches a resource",
		"rpc Plugin.WatchFrontendResources": "how a plugin's page watches resources",
		"rpc Plugin.WatchSurface":           "as Plugin.GetSurface",
		"topic page.Changed":                "tells the windows to load a page again",
		"topic page.StorageChanged":         "as Page.PageStorage",
		"verb daemon.status":                "as Health.Ping",
		"verb data.list":                    "the resources that there are",
		"verb data.read":                    "how the command line reads a resource",
		"verb data.watch":                   "how the command line watches a resource",
		"verb page.check":                   "as Page.CheckPage",
		"verb page.get":                     "as Page.GetPage",
	},
}

// same is the verbs that print what an rpc answers, whose entry then stands for both.
var same = map[string]string{
	"verb action.last":            "rpc Action.LastRun",
	"verb action.list":            "rpc Action.List",
	"verb action.runs":            "rpc Action.List",
	"verb action.wait":            "rpc Action.WaitRun",
	"verb app.version":            "rpc Update.Get",
	"verb daemon.version":         "rpc Health.Version",
	"verb dictation.status":       "rpc Dictation.Watch",
	"verb ember.board":            "rpc Ember.WatchBoard",
	"verb ember.followup.list":    "rpc Ember.WatchBoard",
	"verb ember.request.list":     "rpc Ember.WatchBoard",
	"verb ember.request.show":     "rpc Ember.WatchBoard",
	"verb ember.task.list":        "rpc Ember.WatchBoard",
	"verb ember.task.show":        "rpc Ember.WatchBoard",
	"verb ember.task.versions":    "rpc Ember.ListVersions",
	"verb memory.show":            "rpc Memory.Get",
	"verb notification.list":      "rpc Notification.List",
	"verb plugin.env":             "rpc Plugin.Environment",
	"verb plugin.list":            "rpc Plugin.List",
	"verb plugin.logs":            "rpc Plugin.Logs",
	"verb plugin.terminals":       "rpc Terminal.List",
	"verb plugin.threads":         "rpc Thread.List",
	"verb pr.checks":              "rpc Gh.GetPullRequest",
	"verb project.list":           "rpc Project.List",
	"verb search.get":             "rpc Search.Get",
	"verb search.recent":          "rpc Search.ListRecent",
	"verb settings.get":           "rpc Settings.Get",
	"verb terminal.list":          "rpc Terminal.List",
	"verb thread.agents":          "rpc Thread.Get",
	"verb thread.checkouts":       "rpc Thread.Checkouts",
	"verb thread.commands":        "rpc Thread.SlashCommands",
	"verb thread.flags":           "rpc Thread.Get",
	"verb thread.get":             "rpc Thread.Get",
	"verb thread.items":           "rpc Thread.ListItems",
	"verb thread.list":            "rpc Thread.List",
	"verb thread.placement.check": "rpc Thread.CheckPlacement",
	"verb thread.prompts":         "rpc Thread.ListPrompts",
	"verb thread.read":            "rpc Thread.ListItems",
	"verb thread.reports":         "rpc Thread.List",
	"verb thread.search":          "rpc Thread.Search",
	"verb thread.snooze.events":   "rpc Thread.SnoozeEvents",
	"verb thread.subscriptions":   "rpc Thread.ListSubscriptions",
	"verb thread.wait":            "rpc Thread.Wait",
	"verb workspace.list":         "rpc Workspace.List",
	"verb worktree.editors":       "rpc GitOps.ListEditorApps",
}

// changes are the rpcs that do something rather than tell something.
var changes = []string{
	"rpc Action.Create", "rpc Action.Delete", "rpc Action.Run", "rpc Action.StopRun", "rpc Action.Update",
	"rpc Command.Invoke",
	"rpc Dictation.Accessibility", "rpc Dictation.Audio", "rpc Dictation.CancelDownload", "rpc Dictation.ComposerTarget", "rpc Dictation.Download", "rpc Dictation.Inputs", "rpc Dictation.MicDenied", "rpc Dictation.RemoveModel", "rpc Dictation.Start", "rpc Dictation.Stop",
	"rpc Event.SetClientState",
	"rpc Filesystem.WriteFile",
	"rpc Gh.AddPullRequestComment", "rpc Gh.MergePullRequest", "rpc Gh.RevertPullRequest", "rpc Gh.SetPullRequestAutoMerge", "rpc Gh.SetPullRequestCheckbox", "rpc Gh.SetPullRequestClosed", "rpc Gh.SetPullRequestDraft", "rpc Gh.SetReviewRequest", "rpc Gh.SubmitPullRequestReview",
	"rpc GitOps.CreatePullRequest", "rpc GitOps.Fetch", "rpc GitOps.OpenEditor", "rpc GitOps.OpenPullRequest", "rpc GitOps.OpenUrl", "rpc GitOps.Pull", "rpc GitOps.Push", "rpc GitOps.Reveal",
	"rpc Layout.Apply", "rpc Layout.ImportLegacy", "rpc Layout.SetViewport",
	"rpc Page.ApproveArtifactAction", "rpc Page.ArtifactCredential", "rpc Page.InvokeArtifactAction", "rpc Page.SetPageStorage",
	"rpc Plugin.Act", "rpc Plugin.CallFrontend", "rpc Plugin.DecideSecretShare", "rpc Plugin.DeleteSecret", "rpc Plugin.Dev", "rpc Plugin.Disable", "rpc Plugin.Enable", "rpc Plugin.Install", "rpc Plugin.PageCredential", "rpc Plugin.Reload", "rpc Plugin.ReportPageErrors", "rpc Plugin.RequestPageBackend", "rpc Plugin.Restart", "rpc Plugin.Uninstall", "rpc Plugin.Update",
	"rpc Project.CleanupWorktrees", "rpc Project.Clone", "rpc Project.Create", "rpc Project.CreateWorktree", "rpc Project.Delete", "rpc Project.DeleteBranch", "rpc Project.InitGit", "rpc Project.Publish", "rpc Project.Refresh", "rpc Project.Register", "rpc Project.RemoveWorktree", "rpc Project.Rename", "rpc Project.SetIncludeIgnored", "rpc Project.Unregister",
	"rpc Search.Clear", "rpc Search.Forget", "rpc Search.MarkSeen", "rpc Search.OpenHit", "rpc Search.Promote", "rpc Search.RecordFind", "rpc Search.Report", "rpc Search.StartAgent", "rpc Search.Stop",
	"rpc Settings.ImportBackdrop", "rpc Settings.RemoveBackdrop", "rpc Settings.Update",
	"rpc Terminal.Close", "rpc Terminal.Create", "rpc Terminal.Kill", "rpc Terminal.Remove", "rpc Terminal.Resize", "rpc Terminal.Write",
	"rpc Thread.AddNote", "rpc Thread.AddProject", "rpc Thread.Archive", "rpc Thread.Ask", "rpc Thread.CancelMessage", "rpc Thread.CancelSetup", "rpc Thread.ClearFlags", "rpc Thread.ClearSnoozeEnded", "rpc Thread.Compact", "rpc Thread.Create", "rpc Thread.DiscardSetup", "rpc Thread.Fork", "rpc Thread.Interrupt", "rpc Thread.Label", "rpc Thread.LinkPullRequest", "rpc Thread.MarkUnread", "rpc Thread.McpReconnect", "rpc Thread.Move", "rpc Thread.PassUp", "rpc Thread.Pin", "rpc Thread.RegenerateName", "rpc Thread.Remove", "rpc Thread.RemoveProject", "rpc Thread.Rename", "rpc Thread.Report", "rpc Thread.Reseed", "rpc Thread.ResendMessage", "rpc Thread.Respond", "rpc Thread.Restart", "rpc Thread.RetrySetup", "rpc Thread.RunIn", "rpc Thread.Send", "rpc Thread.SetBudget", "rpc Thread.SetEffort", "rpc Thread.SetModel", "rpc Thread.SetPermissionMode", "rpc Thread.SetWorkspace", "rpc Thread.ShowHtml", "rpc Thread.ShowTheme", "rpc Thread.Snooze", "rpc Thread.StageAttachment", "rpc Thread.StopShell", "rpc Thread.StopWaiting", "rpc Thread.Subscribe", "rpc Thread.Unsubscribe",
	"rpc Ui.PublishShot", "rpc Ui.PublishTheme", "rpc Ui.PublishThemeReport",
	"rpc Update.Check", "rpc Update.Download", "rpc Update.Install", "rpc Update.Relaunch", "rpc Update.RequestRestart",
	"rpc Workspace.AddProject", "rpc Workspace.Create", "rpc Workspace.Remove", "rpc Workspace.RemoveProject", "rpc Workspace.Rename", "rpc Workspace.SetDefaultPrimary", "rpc Workspace.SetRoot",
}
