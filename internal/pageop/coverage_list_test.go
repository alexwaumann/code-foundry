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
	// spoken: what the user says, also into other apps. No page, plugin or thread hears it.
	spoken reason = "spoken"
	// plumbing: how the app, its pages and its host talk to the daemon. What goes through it is
	// public, or the caller's own.
	plumbing reason = "plumbing"
	// noView: no view could want it, however much of the app it replaces. It serves one act that
	// no page can do, or sums up what a public read says. The entry names that act or that read.
	noView reason = "no view"
)

var listed = lists{covered: covered, same: same, changes: changes, private: private}

// inParts are the streams that are one answer, piece by piece, and no news of a change.
var inParts = []string{"rpc Filesystem.SearchText"}

// covered is what public resources give, all of it, by the resources that do.
var covered = map[string][]string{
	"rpc Gh.GetBranchPullRequests":         {"pr.branch"},
	"rpc Gh.GetBranchesPullRequests":       {"pr.branch"},
	"rpc Gh.GetDashboard":                  {"pr.dashboard"},
	"rpc Gh.GetPullRequest":                {"pr.checks", "pr.get"},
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
	"rpc Dictation.Watch":                  {"dictation.status"},
	"rpc Ember.GetVersion":                 {"ember.task.version"},
	"rpc Ember.GetVersionFile":             {"ember.task.version.file"},
	"rpc Ember.ListVersions":               {"ember.task.versions"},
	"rpc Ember.WatchBoard":                 {"ember.board", "ember.request.list", "ember.followup.list", "ember.status"},
	"rpc Filesystem.InferFiles":            {"file.infer"},
	"rpc Filesystem.ListDirectories":       {"file.directories"},
	"rpc Filesystem.ListSkills":            {"checkout.skills"},
	"rpc Filesystem.SearchFiles":           {"file.match"},
	"rpc Filesystem.SearchText":            {"file.match.text"},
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
	"rpc Thread.ReadAttachment":            {"thread.attachment"},
	"rpc Thread.Search":                    {"thread.search"},
	"rpc Thread.SlashCommands":             {"thread.commands"},
	"rpc Thread.SnoozeEvents":              {"thread.snooze.events"},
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
	"rpc Health.Version":                   {"daemon.version"},
	"rpc Notification.List":                {"notification.list", "notification.get"},
	"rpc Plugin.Browse":                    {"plugin.browse"},
	"rpc Plugin.Environment":               {"plugin.environment"},
	"rpc Plugin.FollowLogs":                {"plugin.logs"},
	"rpc Plugin.List":                      {"plugin.list", "plugin.get"},
	"rpc Plugin.Logs":                      {"plugin.logs"},
	"rpc Settings.Get":                     {"settings.get", "settings.file"},
	"rpc Settings.GetSchema":               {"settings.schema"},
	"rpc Settings.ListBackdrops":           {"backdrop.list"},
	"rpc Settings.ReadBackdrop":            {"backdrop.read"},
	"rpc Skill.Installed":                  {"skill.installed"},
	"rpc Skill.Registries":                 {"skill.registries"},
	"rpc Skill.Search":                     {"skill.search"},
	"rpc Update.Get":                       {"update.get"},
	"rpc Update.Watch":                     {"update.get"},

	"topic action.Event":                 {"action.list", "action.last", "action.runs"},
	"topic action.RunOutput":             {"action.run.output"},
	"topic gh.BranchPullRequestsUpdated": {"pr.branch"},
	"topic gh.DashboardUpdated":          {"pr.dashboard"},
	"topic gh.Polled":                    {"pr.dashboard"},
	// What was asked of a review is in reviewRequests, and of the user in the dashboard's
	// reviewRequested. Each other change it names is a field whose value before the watcher has,
	// and one that appeared is a row that was not there.
	"topic gh.PullRequestChanged":       {"pr.get", "pr.dashboard", "pr.branch"},
	"topic gh.PullRequestDetailUpdated": {"pr.detail"},
	"topic gh.PullRequestUpdated":       {"pr.get", "pr.checks"},
	"topic gh.PullRequestLanded":        {"pr.get"},
	"topic gh.RepoActivityUpdated":      {"repo.activity"},
	"topic gh.ViewerUpdated":            {"pr.viewer"},
	"topic project.CheckoutChanged":     {"git.changes", "git.refs"},
	"topic project.GitStatusChanged":    {"git.worktrees", "git.worktree"},
	"topic project.FileWritten":         {"file.stat"},
	"topic project.Event":               {"project.list", "project.get", "git.worktrees", "git.worktree", "git.changes"},
	"topic workspace.Event":             {"workspace.list", "workspace.get"},
	"topic operation.Event":             {"git.operations"}, // it also says what the app opened in an editor, Finder or the browser, of which nothing is left to tell
	"topic operation.Forgotten":         {"git.operations", "git.operation.get", "git.operation.output"},
	"topic operation.OutputChanged":     {"git.operation.output"},
	"topic dictation.Changed":           {"dictation.status"},
	"topic ember.Changed":               {"ember.board", "ember.request.list", "ember.followup.list", "ember.status"},
	"topic ember.MemoryChanged":         {"ember.memory.list"},
	"topic memory.Event":                {"memory.get"},
	"topic search.Changed":              {"search.get", "search.recent"},
	"topic thread.Event":                {"thread.list", "thread.get", "thread.agents", "thread.usage", "thread.removed"},
	"topic thread.SubscriptionsChanged": {"thread.subscriptions"},
	"topic thread.ThreadEvent":          {"thread.transcript", "thread.pending", "thread.mcp", "thread.commands"},
	"topic terminal.TerminalRemoved":    {"terminal.list", "terminal.get"},
	"topic terminal.TerminalUpdated":    {"terminal.list", "terminal.get"},
	"topic terminal.TextChanged":        {"terminal.text"},
	"topic backdrop.Changed":            {"backdrop.list"},
	"topic notification.Event":          {"notification.list", "notification.get"},
	"topic plugin.Event":                {"plugin.list", "plugin.get", "plugin.installs", "plugin.browse", "plugin.environment"},
	"topic settings.Changed":            {"settings.get", "settings.file"},
	"topic skill.Event":                 {"skill.installed", "skill.registries", "skill.search"},
	"topic update.Event":                {"update.get"},
	"topic usertheme.Changed":           {"theme.list", "theme.get", "theme.check"},

	"verb ember.archive.list":     {"ember.archive.list"},
	"verb ember.archive.read":     {"ember.archive.read"},
	"verb ember.memory.list":      {"ember.memory.list"},
	"verb ember.recall":           {"ember.recall"},
	"verb ember.request.messages": {"ember.request.messages"},
	"verb ember.status":           {"ember.status"},
	"verb daemon.capabilities":    {"daemon.capabilities", "daemon.version", "plugin.list", "skill.installed", "settings.schema"},
	"verb plugin.wakes":           {"plugin.list"},
	"verb settings.file":          {"settings.file"},
	"verb theme.check":            {"theme.check"},
	"verb theme.list":             {"theme.list"},
	"verb theme.get":              {"theme.get"},
	"verb thread.usage":           {"thread.usage", "thread.agents"},
}

// records are the messages that a resource gives field by field, so that a field which the
// daemon tells and the resource does not cannot go unnoticed (TestEveryFieldIsPublic). A field
// that is not here has its own name in the resource.
var records = map[string]record{
	"Action":          {resource: "action.list", at: "items"},
	"ActionRunRecord": {resource: "action.list", at: "items.lastRun"},
	"ActionRun": {
		resource: "action.run.get",
		as:       map[string]string{"output": "action.run.output text", "outputTruncated": "action.run.output before", "finishedAt": "endedAt"},
	},
	"Terminal": {
		resource: "terminal.get",
		as:       map[string]string{"exitedAt": "endedAt"},
		without: map[string]string{
			"foreground":  "a command line, whose arguments can hold a secret. busy says that there is one",
			"lastCommand": "as foreground",
		},
	},
	"GitOp": {
		resource: "git.operation.get",
		as:       map[string]string{"output": "git.operation.output text", "finishedAt": "endedAt"},
		without:  map[string]string{"durationMs": "from startedAt to endedAt"},
	},
	"EditorApp": {resource: "editor.list", at: "items"},
	"AppIcon": {
		resource: "editor.icon",
		as:       map[string]string{"png": "contents"},
		without:  map[string]string{"bundleId": "the app that was asked for"},
	},
	"PullRequest": {
		resource: "pr.get",
		as: map[string]string{
			"repoSlug": "repo", "nodeId": "id", "author": "author.login", "isCrossRepository": "crossRepository",
			"headRepoSlug": "head.repo", "headRef": "head.branch", "headSha": "head.sha", "baseRef": "base.branch", "baseSha": "base.sha",
			"reviewDecision": "review.decision", "reviewRequests": "review.requested.items", "latestReviews": "review.latest.items",
			"reviewRequestsTotal": "review.requested.total", "latestReviewsTotal": "review.latest.total",
			"mergeStateStatus": "mergeStatus",
		},
	},
	"PullRequestDetail": {
		resource: "pr.detail",
		as: map[string]string{
			"nodeId": "pullRequest.id", "commits": "commit.commits.items", "commitCount": "commit.commits.total",
			"checks": "commit.checks.items", "checksTruncated": "commit.checks.more",
			"labelsTruncated": "labels.more", "reviewersTruncated": "reviewers.more", "commentsTruncated": "comments.more",
			"reviewThreadsTruncated": "reviewThreads.more",
			"viewerCanUpdate":        "viewer.canUpdate", "viewerCanClose": "viewer.canClose", "viewerCanReopen": "viewer.canReopen",
			"viewerPermission": "viewer.permission", "mergeMethodsAllowed": "merging.methods", "autoMergeAllowed": "merging.autoMerge.allowed",
			"autoMergeEnabled": "merging.autoMerge.enabled", "autoMergeMethod": "merging.autoMerge.method", "mergedBy": "mergedBy.login",
			"lastError": "error", "fetchFailed": "error",
		},
	},
	"PullRequestLabel": {resource: "pr.detail", at: "labels.items"},
	"PullRequestReviewer": {
		resource: "pr.detail", at: "reviewers.items",
		as: map[string]string{"isTeam": "kind", "isBot": "bot"},
	},
	"PullRequestComment": {
		resource: "pr.detail", at: "comments.items",
		as: map[string]string{"author": "author.login", "authorIsBot": "author.bot", "authorAvatarUrl": "author.avatarUrl"},
	},
	"PullRequestReviewThread": {
		resource: "pr.detail", at: "reviewThreads.items",
		as: map[string]string{"isResolved": "resolved", "isOutdated": "outdated", "comments": "comments.items", "commentsTruncated": "comments.more"},
	},
	"PullRequestCommit": {
		resource: "pr.detail", at: "commit.commits.items",
		as: map[string]string{"headline": "subject", "authorLogin": "author.login", "authorName": "author.name"},
	},
	"CheckRun": {resource: "pr.detail", at: "commit.checks.items", as: map[string]string{"completedAt": "endedAt"}},
	"DefaultBranchStatus": {
		resource: "repo.activity", at: "defaultBranch",
		as: map[string]string{"rollup": "checks", "lastError": "error", "sha": "commit.sha", "headline": "commit.subject", "committedAt": "commit.committedAt"},
	},
	"GitHubRepository": {resource: "repo.get", as: map[string]string{"isArchived": "archived", "isFork": "fork"}},
	"Project": {
		resource: "project.list", at: "items",
		as: map[string]string{"remotes": "git.worktrees remotes", "worktrees": "git.worktrees worktrees", "githubSlug": "repo"},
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
	"Workspace": {resource: "workspace.list", at: "items", as: map[string]string{"members": "projectIds"}},
	// thread.list has the same record.
	"Thread": {
		resource: "thread.get",
		as: map[string]string{
			"checkoutPaths": "checkouts", "depth": "thread.list depths", "kind": "residentName", "autoSavedAfter": "autoSavedAfterSeconds",
			"reportStatus": "report.status", "reportSummary": "report.summary", "reportData": "report.data", "reportAt": "report.createdAt", "reportStale": "report.stale",
			"backgroundAgentsRunning": "background.agentCount", "backgroundShellsRunning": "background.shellCount",
			"backgroundShells": "background.shells", "backgroundWakePending": "background.wakePending",
			"pending": "thread.pending items", "agentRuns": "thread.agents items", "usage": "thread.usage buckets",
			"lastError": "error", "createdBy": "createdByThreadId", "owner": "plugin",
		},
		without: map[string]string{
			"isCaller":    "about the one who asks, not the thread",
			"seedPending": "a step of starting over that ends with the next message. reseedPending says that a thread is to be started over",
		},
	},
	"ThreadSetup":       {resource: "thread.get", at: "setup"},
	"ThreadSetupStep":   {resource: "thread.get", at: "setup.steps", as: map[string]string{"status": "state", "refAt": "refCommittedAt"}},
	"ThreadSnoozeEvent": {resource: "thread.get", at: "snoozeEvent", as: map[string]string{"since": "snoozedAt", "kind": "target.kind"}},
	"ThreadMove":        {resource: "thread.get", at: "pendingMove"},
	"ApiRetry":          {resource: "thread.get", at: "retry"},
	"BackgroundShell":   {resource: "thread.get", at: "background.shells"},
	"LinkedPullRequest": {resource: "thread.get", at: "linkedPullRequests", as: map[string]string{"slug": "repo"}},
	"RemovedThread": {
		resource: "thread.removed", at: "items",
		as: map[string]string{"reportStatus": "report.status", "reportSummary": "report.summary", "reportData": "report.data", "reportAt": "report.createdAt", "createdBy": "createdByThreadId"},
	},
	"FileMatch":     {resource: "file.match", at: "items", as: map[string]string{"isDir": "dir"}},
	"TextFileMatch": {resource: "file.match.text", at: "items", as: map[string]string{"lineCount": "lines.total", "lineCountCapped": "lines.more"}},
	"TextLineMatch": {resource: "file.match.text", at: "items.lines.items", as: map[string]string{"cutStart": "truncatedStart", "cutEnd": "truncatedEnd"}},
	"EmberStatus":   {resource: "ember.status"},
	"EmberTask":     {resource: "ember.task.get", as: map[string]string{"doneAt": "endedAt"}},
	"EmberTaskThread": {resource: "ember.task.get", at: "thread", as: map[string]string{
		"descendantsTotal": "descendants.total", "reportStatus": "report.status", "reportSummary": "report.summary", "reportAt": "report.createdAt",
	}},
	"EmberRequest":          {resource: "ember.request.list", at: "items"},
	"EmberTimer":            {resource: "ember.board", at: "timers"},
	"EmberVersion":          {resource: "ember.task.versions", at: "items", as: map[string]string{"updatedAtMs": "updatedAt"}},
	"EmberFollowUp":         {resource: "ember.followup.list", at: "followUps"},
	"EmberFollowUpProposal": {resource: "ember.followup.list", at: "proposals"},
	"DictationSnapshot": {
		resource: "dictation.status",
		without: map[string]string{
			"anywhere": "a setting", "holdKey": "a setting", "handsFree": "a setting", "sounds": "a setting", "soundVolume": "a setting", "otherAudio": "a setting", "microphone": "a setting", "avoidBluetooth": "a setting", "pasteLastChord": "a setting",
			"composerTarget": "which field of the app's window has the keyboard", "fieldTarget": "as composerTarget",
			"hardware": "what the Settings dialog says of the Mac", "accessibility": "what the Settings dialog asks for", "inputs": "the choices of a setting", "microphonePick": "as inputs",
			"heartbeat": "keeps the app's stream open",
		},
	},
	"DictationModel": {resource: "dictation.status", at: "model", as: map[string]string{"sizeBytes": "size"}},
	"DictationSession": {
		resource: "dictation.status", at: "session",
		without: map[string]string{"clientId": "whether the words go to the app or to another one is the user's"},
	},
	"MemorySnapshot": {resource: "memory.get", without: map[string]string{"version": "counts the changes, for a client that joins a read with a stream"}},
	"MemoryEntry":    {resource: "memory.get", at: "entries", as: map[string]string{"created": "createdAt"}},
	"SearchEntry": {
		resource: "search.get", as: map[string]string{"finishedAt": "endedAt", "status": "state"},
		without: map[string]string{"version": "counts the changes, for a client that joins a read with a stream"},
	},
	"AgentSearchHit":  {resource: "search.get", at: "hits", as: map[string]string{"itemCreatedAt": "createdAt"}},
	"AgentSearchStep": {resource: "search.get", at: "steps"},
	"UsageBucket":     {resource: "thread.usage", at: "buckets"},
	"ThreadAgentRun": {
		resource: "thread.agents", at: "items",
		as: map[string]string{"totalTokens": "contextTokens", "status": "state"},
	},
	"ThreadSubscription": {resource: "thread.subscriptions", at: "items", as: map[string]string{"target": "target.kind", "targetId": "target.threadId"}},
	"SlashCommand":       {resource: "thread.commands", at: "items"},
	"McpServer":          {resource: "thread.mcp", at: "servers", as: map[string]string{"status": "state"}},
	"McpTool":            {resource: "thread.mcp", at: "servers.tools"},
	"SentPrompt":         {resource: "thread.prompts", at: "items", as: map[string]string{"sentAt": "createdAt"}},
	"SearchThreadName":   {resource: "thread.search", at: "threads.items"},
	"SearchThreadGroup":  {resource: "thread.search", at: "groups.items", as: map[string]string{"totalHits": "total", "hits": "items"}},
	"SearchHit": {
		resource: "thread.search", at: "groups.items.items",
		without: map[string]string{"threadId": "the group's"},
	},
	"ThreadCheckout": {
		resource: "thread.checkouts", at: "checkouts",
		as: map[string]string{
			"branch": "worktree.branch", "head": "worktree.head", "isMain": "worktree.main", "status": "worktree.status", "current": "worktree.state", "worktreeMode": "createdWorktree",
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
	"ToolCallItem": {
		resource: "thread.item", at: "tool", as: map[string]string{"inputJson": "input", "resultJson": "result", "status": "state"},
		without: map[string]string{"isError": "state failed says it"},
	},
	"ThreadRequestItem": {
		resource: "thread.item", at: "request",
		as: map[string]string{"toolName": "tool", "inputJson": "input", "suggestionsJson": "allowForSession"},
	},
	"PassedUpQuestion": {resource: "thread.item", at: "request.passedUp", as: map[string]string{"fromThreadId": "threadId", "fromName": "name"}},
	"TurnEndItem": {
		resource: "thread.item", at: "turn",
		as: map[string]string{
			"costUsd": "sessionCostUsd", "turnCostUsd": "costUsd", "isError": "failed",
			"inputTokens": "usage.input", "outputTokens": "usage.output", "cacheReadTokens": "usage.cacheRead", "cacheWriteTokens": "usage.cacheWrite",
		},
	},
	"CompactionItem":    {resource: "thread.item", at: "compaction", as: map[string]string{"preTokens": "before", "postTokens": "after", "summary": "thread.item text"}},
	"NoteItem":          {resource: "thread.item", at: "note", as: map[string]string{"text": "thread.item text", "createdBy": "createdByThreadId"}},
	"ThreadMessageSent": {resource: "thread.item", at: "note.sent"},
	"HtmlItem":          {resource: "thread.item", at: "html"},
	"ThemeItem":         {resource: "thread.item", at: "theme", as: map[string]string{"theme": "id"}},
	// plugin.get has the same record.
	"Plugin": {resource: "plugin.list", at: "items", as: map[string]string{"lastError": "error"}},
	"PluginSurface": {
		resource: "plugin.list", at: "items.surfaces",
		without: map[string]string{
			"available":         "it depends on what a window shows, and is false here for most",
			"unavailableReason": "as available",
			"unknown":           "as available",
		},
	},
	"PluginEnvironment": {
		resource: "plugin.environment", at: "items",
		as: map[string]string{"env": "variables"}, // never the values
	},
	"PluginIndexEntry": {
		resource: "plugin.browse", at: "entries",
		without: map[string]string{"installed": "plugin.get has it by the same name"},
	},
	"PluginRegistry":        {resource: "plugin.browse", at: "registries"},
	"PluginInstallProgress": {resource: "plugin.installs", at: "items"},
	"SettingsSnapshot":      {resource: "settings.file", as: map[string]string{"values": "settings.get items"}},
	"SettingField": {
		resource: "settings.schema", at: "fields",
		as: map[string]string{
			"secret": "hidden", "enumValues": "options.value", "enumLabels": "options.label", "enumDescriptions": "options.description",
			"enumExamples": "options.example", "enumReplaced": "replaced.replacement",
		},
	},
	"Backdrop":        {resource: "backdrop.list", at: "items"},
	"UpdateStatus":    {resource: "update.get", as: map[string]string{"checking": "refreshing", "lastCheckedAt": "fetchedAt", "lastCheckError": "error"}},
	"Notification":    {resource: "notification.list", at: "items", as: map[string]string{"status": "state"}}, // and notification.get
	"InstalledSkill":  {resource: "skill.installed", at: "items", as: map[string]string{"lastUpdated": "updatedAt"}},
	"SkillEntry":      {resource: "skill.search", at: "items", as: map[string]string{"lastUpdated": "updatedAt"}},
	"SkillRegistry":   {resource: "skill.registries", at: "items", as: map[string]string{"refreshedAt": "fetchedAt"}},
	"VersionResponse": {resource: "daemon.version"},
}

// private is what stays out for good.
var private = map[reason]map[string]string{
	secret: {
		"rpc Plugin.ListSecrets":   "the plugins' keys in the Keychain. A plugin has its own from the SDK",
		"verb plugin.secrets.list": "as Plugin.ListSecrets",
	},
	spoken: {
		"rpc Dictation.Session":             "the words of a dictation as they are heard, for the composer or the paste that they go to",
		"topic dictation.SessionEvent":      "as Dictation.Session",
		"rpc Dictation.WatchVocabulary":     "the user's word list for dictation: names of the people and things they work with",
		"rpc Dictation.LearnCorrections":    "it answers the window with what a dictated text taught, words of that list",
		"topic dictation.VocabularyChanged": "as Dictation.WatchVocabulary",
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
		"verb layout.get":                     "as Layout.Get",
		"verb layout.threads-open-as.preview": "which tabs a setting would close",
		"verb space.list":                     "as Layout.Get",
		"verb tab.list":                       "as Layout.Get",
		"verb ui.presence":                    "whether a window has the focus",
	},
	noView: {
		"rpc Thread.PullRequestOwner": "the thread that a task for a pull request goes to instead of the one named: `pr task --thread` looks it up and says where the task went",
		"topic search.Activity":       "the row of the sidebar, summed up from the searches that search.recent has",
		"verb ember.reset.prepare":    "what a reset would clear, with the token for it. Only the user resets Ember, in Settings",
	},
	plumbing: {
		"rpc Command.List":                  "what a client can invoke. `code-foundry help` prints it",
		"rpc Command.Missing":               "why a name is not in Command.List; a page's cf.run gets the same words",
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
		"rpc Page.WatchArtifactResources":   "how a page watches resources",
		"rpc Plugin.ChangePageWatches":      "starts and ends those watches",
		"rpc Plugin.GetSurface":             "what a plugin itself draws",
		"rpc Plugin.PagePreferences":        "what a plugin's page keeps for itself: its preferences",
		"rpc Plugin.ProxyFetch":             "a plugin page's own request",
		"rpc Plugin.SettlePageWatches":      "has those watches show what an action did before its page goes on",
		"rpc Plugin.ShotSurface":            "a picture of what a plugin draws",
		"rpc Plugin.WatchFrontendResources": "how a plugin's page watches resources",
		"rpc Plugin.WatchSurface":           "as Plugin.GetSurface",
		"topic page.Changed":                "tells the windows to load a page again",
		"topic page.StorageChanged":         "as Page.PageStorage",
		"verb daemon.status":                "as Health.Ping",
		"verb data.list":                    "the resources that there are",
		"verb plugin.menu":                  "the plugin commands a thread's or pull request's menu offers: Command.List for that item",
		"verb data.read":                    "how the command line reads a resource",
		"verb data.watch":                   "how the command line watches a resource",
		"verb page.check":                   "as Page.CheckPage",
		"verb page.get":                     "as Page.GetPage",
	},
}

// same is the verbs that print what an rpc answers, whose entry then stands for both.
var same = map[string]string{
	"verb action.last":          "rpc Action.LastRun",
	"verb action.list":          "rpc Action.List",
	"verb action.runs":          "rpc Action.List",
	"verb action.wait":          "rpc Action.WaitRun",
	"verb app.version":          "rpc Update.Get",
	"verb daemon.version":       "rpc Health.Version",
	"verb dictation.status":     "rpc Dictation.Watch",
	"verb ember.board":          "rpc Ember.WatchBoard",
	"verb ember.followup.list":  "rpc Ember.WatchBoard",
	"verb ember.request.list":   "rpc Ember.WatchBoard",
	"verb ember.request.get":    "rpc Ember.WatchBoard",
	"verb ember.task.list":      "rpc Ember.WatchBoard",
	"verb ember.task.get":       "rpc Ember.WatchBoard",
	"verb ember.task.versions":  "rpc Ember.ListVersions",
	"verb memory.get":           "rpc Memory.Get",
	"verb notification.list":    "rpc Notification.List",
	"verb plugin.environment":   "rpc Plugin.Environment",
	"verb plugin.list":          "rpc Plugin.List",
	"verb plugin.logs":          "rpc Plugin.Logs",
	"verb pr.checks":            "rpc Gh.GetPullRequest",
	"verb project.list":         "rpc Project.List",
	"verb search.get":           "rpc Search.Get",
	"verb search.recent":        "rpc Search.ListRecent",
	"verb settings.get":         "rpc Settings.Get",
	"verb terminal.list":        "rpc Terminal.List",
	"verb thread.agents":        "rpc Thread.Get",
	"verb thread.checkouts":     "rpc Thread.Checkouts",
	"verb thread.commands":      "rpc Thread.SlashCommands",
	"verb thread.get":           "rpc Thread.Get",
	"verb thread.list":          "rpc Thread.List",
	"verb thread.prompts":       "rpc Thread.ListPrompts",
	"verb thread.read":          "rpc Thread.ListItems",
	"verb thread.reports":       "rpc Thread.List",
	"verb thread.search":        "rpc Thread.Search",
	"verb thread.snooze.events": "rpc Thread.SnoozeEvents",
	"verb thread.subscriptions": "rpc Thread.ListSubscriptions",
	"verb thread.wait":          "rpc Thread.Wait",
	"verb workspace.list":       "rpc Workspace.List",
	"verb editor.list":          "rpc GitOps.ListEditorApps",
}

// changes are the rpcs that do something rather than tell something.
var changes = []string{
	"rpc Action.Create", "rpc Action.Delete", "rpc Action.Run", "rpc Action.StopRun", "rpc Action.Update",
	"rpc Command.Invoke",
	"rpc Dictation.Accessibility", "rpc Dictation.AddTerm", "rpc Dictation.EditTerm", "rpc Dictation.RemoveTerm", "rpc Dictation.Audio", "rpc Dictation.CancelDownload", "rpc Dictation.ComposerTarget", "rpc Dictation.Download", "rpc Dictation.Inputs", "rpc Dictation.MicDenied", "rpc Dictation.RemoveModel", "rpc Dictation.Start", "rpc Dictation.Stop",
	"rpc Event.SetClientState",
	"rpc Filesystem.WriteFile",
	"rpc Gh.AddPullRequestComment", "rpc Gh.MergePullRequest", "rpc Gh.RevertPullRequest", "rpc Gh.SetPullRequestAutoMerge", "rpc Gh.SetPullRequestCheckbox", "rpc Gh.SetPullRequestClosed", "rpc Gh.SetPullRequestDraft", "rpc Gh.SetReviewRequest", "rpc Gh.SubmitPullRequestReview",
	"rpc GitOps.CreatePullRequest", "rpc GitOps.Fetch", "rpc GitOps.OpenEditor", "rpc GitOps.OpenPullRequest", "rpc GitOps.OpenUrl", "rpc GitOps.Pull", "rpc GitOps.Push", "rpc GitOps.Reveal",
	"rpc Layout.Apply", "rpc Layout.ImportLegacy", "rpc Layout.SetViewport",
	"rpc Page.ApproveArtifactAction", "rpc Page.ArtifactCredential", "rpc Page.InvokeArtifactAction", "rpc Page.SetPageStorage",
	"rpc Plugin.Act", "rpc Plugin.CallFrontend", "rpc Plugin.DeleteSecret", "rpc Plugin.Dev", "rpc Plugin.Disable", "rpc Plugin.Enable", "rpc Plugin.Install", "rpc Plugin.PageCredential", "rpc Plugin.Reload", "rpc Plugin.ReportPageErrors", "rpc Plugin.RequestPageBackend", "rpc Plugin.Restart", "rpc Plugin.SetSkill", "rpc Plugin.Uninstall", "rpc Plugin.Update",
	"rpc Project.CleanupWorktrees", "rpc Project.Clone", "rpc Project.Create", "rpc Project.CreateWorktree", "rpc Project.Delete", "rpc Project.DeleteBranch", "rpc Project.InitGit", "rpc Project.Publish", "rpc Project.Refresh", "rpc Project.Register", "rpc Project.RemoveWorktree", "rpc Project.Rename", "rpc Project.SetIncludeIgnored", "rpc Project.Unregister",
	"rpc Search.Clear", "rpc Search.Forget", "rpc Search.MarkSeen", "rpc Search.OpenHit", "rpc Search.Promote", "rpc Search.RecordFind", "rpc Search.Report", "rpc Search.StartAgent", "rpc Search.Stop",
	"rpc Settings.ImportBackdrop", "rpc Settings.RemoveBackdrop", "rpc Settings.Update",
	"rpc Terminal.Close", "rpc Terminal.Create", "rpc Terminal.Kill", "rpc Terminal.Remove", "rpc Terminal.Resize", "rpc Terminal.Write",
	"rpc Thread.AddNote", "rpc Thread.AddProject", "rpc Thread.Archive", "rpc Thread.Ask", "rpc Thread.CancelMessage", "rpc Thread.CancelSetup", "rpc Thread.ClearSnoozeEnded", "rpc Thread.Compact", "rpc Thread.Create", "rpc Thread.DiscardSetup", "rpc Thread.Fork", "rpc Thread.Interrupt", "rpc Thread.Label", "rpc Thread.LinkPullRequest", "rpc Thread.MarkUnread", "rpc Thread.McpReconnect", "rpc Thread.Move", "rpc Thread.PassUp", "rpc Thread.Pin", "rpc Thread.RegenerateName", "rpc Thread.Remove", "rpc Thread.RemoveProject", "rpc Thread.Rename", "rpc Thread.Report", "rpc Thread.Reseed", "rpc Thread.ResendMessage", "rpc Thread.Respond", "rpc Thread.Restart", "rpc Thread.RetrySetup", "rpc Thread.RunIn", "rpc Thread.Send", "rpc Thread.SetBudget", "rpc Thread.SetEffort", "rpc Thread.SetModel", "rpc Thread.SetPermissionMode", "rpc Thread.SetWorkspace", "rpc Thread.ShowHtml", "rpc Thread.ShowTheme", "rpc Thread.Snooze", "rpc Thread.StageAttachment", "rpc Thread.StopShell", "rpc Thread.StopWaiting", "rpc Thread.Subscribe", "rpc Thread.Unsubscribe",
	"rpc Ui.PublishShot", "rpc Ui.PublishTheme", "rpc Ui.PublishThemeReport",
	"rpc Update.Check", "rpc Update.Download", "rpc Update.Install", "rpc Update.Relaunch", "rpc Update.RequestRestart",
	"rpc Workspace.AddProject", "rpc Workspace.Create", "rpc Workspace.Remove", "rpc Workspace.RemoveProject", "rpc Workspace.Rename", "rpc Workspace.SetDefaultPrimary", "rpc Workspace.SetRoot",
}
