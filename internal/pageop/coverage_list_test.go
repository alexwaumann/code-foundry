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
	"rpc Gh.GetBranchPullRequests":         {"pr.list"},
	"rpc Gh.GetBranchesPullRequests":       {"pr.list"},
	"rpc Gh.GetDashboard":                  {"pr.list"},
	"rpc Gh.GetPullRequestDetail":          {"pr.get"},
	"rpc Gh.GetPullRequestDiff":            {"diff.get"}, // the patch between two commits is always the same
	"rpc Gh.GetPullRequestFile":            {"diff.file", "pr.image"},
	"rpc Gh.GetRepoActivity":               {"project.list"},
	"rpc Gh.GetViewer":                     {"pr.list"},
	"rpc Gh.ListReviewerCandidates":        {"pr.reviewers"},
	"rpc Filesystem.ReadFile":              {"file.read", "file.stat"},
	"rpc Project.CompareWorktree":          {"diff.get"},
	"rpc Project.GetCompareCommit":         {"git.log"},
	"rpc Project.GetWorktreeCompareFile":   {"diff.file"},
	"rpc Project.ListCompareCommits":       {"git.log"},
	"rpc Project.GetWorktreeDetail":        {"diff.get"}, // the branch's files with their lines are a comparison
	"rpc Project.InspectFolder":            {"project.inspect"},
	"rpc Project.ListPublishOwners":        {"project.publish-owners"},
	"rpc Project.ListRefs":                 {"git.branch.list"},
	"rpc Project.LookupGitHub":             {"repo.get"},
	"rpc Project.SearchGitHub":             {"repo.search"},
	"rpc Dictation.Watch":                  {"dictation.status"},
	"rpc Dictation.WatchVocabulary":        {"dictation.vocabulary.list"},
	"rpc Ember.GetVersion":                 {"ember.task.version"},
	"rpc Ember.GetVersionFile":             {"ember.task.version.file"},
	"rpc Ember.ListVersions":               {"ember.task.versions"},
	"rpc Ember.WatchBoard":                 {"ember.task.list", "ember.request.list", "ember.followup.list", "ember.status"},
	"rpc Filesystem.InferFiles":            {"file.infer"},
	"rpc Filesystem.ListDirectories":       {"file.directories"},
	"rpc Filesystem.ListSkills":            {"skill.list"},
	"rpc Filesystem.SearchFiles":           {"file.match"},
	"rpc Filesystem.SearchText":            {"file.search"},
	"rpc Filesystem.SuggestIncludeIgnored": {"file.ignored"},
	"rpc Filesystem.ViewableFiles":         {"file.stat"},
	"rpc Memory.Get":                       {"memory.list"},
	"rpc Search.Get":                       {"search.list"},
	"rpc Search.Watch":                     {"search.list"},
	"rpc Search.WatchRecent":               {"search.list"},
	"rpc Thread.List":                      {"thread.list", "usage.get"},
	"rpc Thread.ListItems":                 {"thread.read", "thread.list"},
	"rpc Thread.ListPrompts":               {"thread.search"},
	"rpc Thread.McpStatus":                 {"mcp.list"},
	"rpc Thread.ReadAttachment":            {"file.read"},
	"rpc Thread.Search":                    {"thread.search"},
	// Its slash commands are the composer's, which lists them as / is typed: a thread knows its own.
	"rpc Thread.BuiltinSlashCommands": {"thread.commands.builtin"},
	"rpc Thread.CheckPlacement":       {"thread.placement"},
	"rpc Thread.WatchThread":          {"thread.read", "thread.agents", "mcp.list", "thread.subscriptions"},
	"rpc Action.GetRun":               {"action.runs", "action.output"},
	"rpc Action.LastRun":              {"action.list"},
	"rpc GitOps.ListAppIcons":         {"file.apps"},
	"rpc GitOps.ListEditorApps":       {"file.apps"},
	"rpc Terminal.Attach":             {"terminal.text", "terminal.list"}, // the escape codes are for an emulator: these say what they show
	"rpc Health.Version":              {"app.status"},
	"rpc Plugin.Browse":               {"plugin.search"},
	"rpc Plugin.Environment":          {"plugin.list"},
	"rpc Plugin.FollowLogs":           {"plugin.logs"},
	"rpc Plugin.List":                 {"plugin.list"},
	"rpc Plugin.Logs":                 {"plugin.logs"},
	"rpc Settings.GetSchema":          {"settings.get"},
	"rpc Settings.ListBackdrops":      {"backdrop.list"},
	"rpc Settings.ReadBackdrop":       {"backdrop.read"},
	"rpc Skill.Installed":             {"skill.list"},
	"rpc Skill.Registries":            {"skill.search"},
	"rpc Skill.Search":                {"skill.search"},
	"rpc Update.Get":                  {"app.status"},
	"rpc Update.Watch":                {"app.status"},

	"topic action.Event":                 {"action.list", "action.runs"},
	"topic artifact.Changed":             {"artifact.list"},
	"verb artifact.list":                 {"artifact.list"},
	"topic action.RunOutput":             {"action.output"},
	"topic gh.BranchPullRequestsUpdated": {"pr.list"},
	"topic gh.DashboardUpdated":          {"pr.list"},
	"topic gh.Polled":                    {"pr.list"},
	// What was asked of a review is in reviewRequests, and of the user in the list of
	// pr.list relation review-requested. Each other change it names is a field whose value before the watcher has,
	// and one that appeared is a row that was not there.
	"topic gh.PullRequestChanged":       {"pr.get", "pr.list"},
	"topic gh.PullRequestDetailUpdated": {"pr.get"},
	"topic gh.PullRequestUpdated":       {"pr.get"},
	"topic gh.PullRequestLanded":        {"pr.get"},
	"topic gh.RepoActivityUpdated":      {"project.list"},
	"topic gh.ViewerUpdated":            {"pr.list"},
	"topic project.CheckoutChanged":     {"diff.get", "git.branch.list"},
	"topic project.GitStatusChanged":    {"worktree.list"},
	"topic project.FileWritten":         {"file.stat"},
	"topic unsaved.Changed":             {"file.stat"},
	"topic project.Event":               {"project.list", "worktree.list", "diff.get"},
	"topic workspace.Event":             {"workspace.list"},
	"topic operation.Event":             {"worktree.list"}, // it also says what the app opened in an editor, Finder or the browser, of which nothing is left to tell
	"topic operation.Forgotten":         {"worktree.list"},
	"topic operation.OutputChanged":     {"worktree.list"},
	"topic dictation.Changed":           {"dictation.status"},
	"topic dictation.VocabularyChanged": {"dictation.vocabulary.list"},
	"topic ember.Changed":               {"ember.task.list", "ember.request.list", "ember.followup.list", "ember.status"},
	"topic ember.MemoryChanged":         {"ember.memory.list"},
	"topic memory.Event":                {"memory.list"},
	"topic search.Changed":              {"search.list"},
	"topic thread.Event":                {"thread.list", "thread.agents", "usage.get"},
	"topic thread.SubscriptionsChanged": {"thread.subscriptions"},
	"topic thread.ThreadEvent":          {"thread.read", "thread.list", "mcp.list"},
	"topic terminal.TerminalRemoved":    {"terminal.list"},
	"topic terminal.TerminalUpdated":    {"terminal.list"},
	"topic terminal.TextChanged":        {"terminal.text"},
	"topic backdrop.Changed":            {"backdrop.list"},
	"topic notification.Event":          {"notification.list"},
	"topic plugin.Event":                {"plugin.list", "plugin.search"},
	"topic request.Changed":             {"request.list"},
	"topic settings.Changed":            {"settings.get"},
	"topic skill.Event":                 {"skill.list", "skill.search"},
	"topic update.Event":                {"app.status"},
	"topic usertheme.Changed":           {"theme.list"},

	"verb request.list":           {"request.list"},
	"verb ember.archive.list":     {"ember.archive.list"},
	"verb ember.archive.read":     {"ember.archive.read"},
	"verb ember.memory.list":      {"ember.memory.list"},
	"verb ember.recall":           {"ember.recall"},
	"verb ember.request.messages": {"ember.request.messages"},
	"verb ember.status":           {"ember.status"},
	"verb daemon.capabilities":    {"daemon.capabilities", "app.status", "plugin.list", "skill.list", "settings.get"},
	"verb theme.list":             {"theme.list"},
	"verb usage.get":              {"usage.get", "thread.agents"},
	"verb notification.list":      {"notification.list"},
	"verb search.list":            {"search.list"},
	"verb settings.get":           {"settings.get"},
	"verb terminal.list":          {"terminal.list"},
	"verb workspace.list":         {"workspace.list"},
	"verb action.list":            {"action.list", "action.runs"},
	"verb action.runs":            {"action.list", "action.runs"},
	"verb action.output":          {"action.output"},
	"verb file.apps":              {"file.apps"},
	"verb pr.get":                 {"pr.get"},
	"verb pr.list":                {"pr.list"},
	"verb project.list":           {"project.list"},
	"verb thread.agents":          {"thread.list"},
	"verb worktree.list":          {"worktree.list"},
	"verb thread.subscriptions":   {"thread.subscriptions"},
	"verb thread.wait":            {"thread.list", "thread.read"},

	// The reads that RegisterReads gives a command of their names: each prints its read.
	"verb diff.file":       {"diff.file"},
	"verb diff.get":        {"diff.get"},
	"verb file.match":      {"file.match"},
	"verb file.read":       {"file.read"},
	"verb file.search":     {"file.search"},
	"verb file.stat":       {"file.stat"},
	"verb git.branch.list": {"git.branch.list"},
	"verb git.log":         {"git.log"},
	"verb pr.image":        {"pr.image"},
	"verb pr.reviewers":    {"pr.reviewers"},
	"verb terminal.text":   {"terminal.text"},
}

// records are the messages that a resource gives field by field, so that a field which the
// daemon tells and the resource does not cannot go unnoticed (TestEveryFieldIsPublic). A field
// that is not here has its own name in the resource.
var records = map[string]record{
	"Action":          {resource: "action.list", at: "items", as: map[string]string{"inTerminal": "mode"}},
	"ActionRunRecord": {resource: "action.list", at: "items.lastRun"},
	"ActionRun": {
		resource: "action.runs", at: "items",
		as: map[string]string{"output": "action.output text", "outputTruncated": "action.output before", "finishedAt": "endedAt"},
	},
	"Terminal": {
		resource: "terminal.list", at: "items",
		as: map[string]string{"exitedAt": "endedAt"},
		without: map[string]string{
			"foreground":  "a command line, whose arguments can hold a secret. busy says that there is one",
			"lastCommand": "as foreground",
		},
	},
	"GitOp": {
		resource: "worktree.list", at: "items.operations",
		as:      map[string]string{"output": "output.text", "finishedAt": "endedAt"},
		without: map[string]string{"durationMs": "from startedAt to endedAt"},
	},
	"EditorApp": {resource: "file.apps", at: "items"},
	"AppIcon": {
		resource: "file.apps", at: "items.icon",
		as:      map[string]string{"png": "contents"},
		without: map[string]string{"bundleId": "the app that was asked for"},
	},
	"PullRequest": {
		resource: "pr.get", at: "pullRequest",
		as: map[string]string{
			"repoSlug": "repo", "nodeId": "id", "author": "author.login", "isCrossRepository": "crossRepository",
			"headRepoSlug": "head.repo", "headRef": "head.branch", "headSha": "head.sha", "baseRef": "base.branch", "baseSha": "base.sha",
			"reviewDecision": "review.decision", "reviewRequests": "review.requested.items", "latestReviews": "review.latest.items",
			"reviewRequestsTotal": "review.requested.total", "latestReviewsTotal": "review.latest.total",
			"mergeStateStatus": "mergeStatus",
		},
	},
	"PullRequestDetail": {
		resource: "pr.get",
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
	"PullRequestLabel": {resource: "pr.get", at: "labels.items"},
	"PullRequestReviewer": {
		resource: "pr.get", at: "reviewers.items",
		as: map[string]string{"isTeam": "kind", "isBot": "bot"},
	},
	"PullRequestComment": {
		resource: "pr.get", at: "comments.items",
		as: map[string]string{"author": "author.login", "authorIsBot": "author.bot", "authorAvatarUrl": "author.avatarUrl"},
	},
	"PullRequestReviewThread": {
		resource: "pr.get", at: "reviewThreads.items",
		as: map[string]string{"isResolved": "resolved", "isOutdated": "outdated", "comments": "comments.items", "commentsTruncated": "comments.more"},
	},
	"PullRequestCommit": {
		resource: "pr.get", at: "commit.commits.items",
		as: map[string]string{"headline": "subject", "authorLogin": "author.login", "authorName": "author.name"},
	},
	"CheckRun": {resource: "pr.get", at: "commit.checks.items", as: map[string]string{"completedAt": "endedAt"}},
	"DefaultBranchStatus": {
		resource: "project.list", at: "items.activity.defaultBranch",
		as: map[string]string{"rollup": "checks", "lastError": "error", "sha": "commit.sha", "headline": "commit.subject", "committedAt": "commit.committedAt"},
	},
	"GitHubRepository": {resource: "repo.get", as: map[string]string{"isArchived": "archived", "isFork": "fork"}},
	"Project": {
		resource: "project.list", at: "items",
		as: map[string]string{"worktrees": "worktree.list items", "githubSlug": "repo"},
	},
	"Worktree": {
		resource: "worktree.list", at: "items",
		as:      map[string]string{"projectId": "project", "isMain": "main", "landed": "status.base.landed", "mergedClean": "cleanup.removable", "cleanupReason": "cleanup.reason"},
		without: map[string]string{"detached": "it has no branch"},
	},
	"GitStatus": {
		resource: "worktree.list", at: "items",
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
	"Thread": {
		resource: "thread.list", at: "items",
		as: map[string]string{
			"checkoutPaths": "checkouts", "depth": "thread.list depths", "kind": "residentName", "autoSavedAfter": "autoSavedAfterSeconds",
			"reportStatus": "report.status", "reportSummary": "report.summary", "reportData": "report.data", "reportAt": "report.createdAt", "reportStale": "report.stale",
			"backgroundAgentsRunning": "background.agentCount", "backgroundShellsRunning": "background.shellCount",
			"backgroundShells": "background.shells", "backgroundWakePending": "background.wakePending",
			"pending": "thread.list pending", "agentRuns": "thread.agents items", "usage": "usage.get buckets",
			"lastError": "error", "createdBy": "createdByThreadId", "owner": "plugin",
		},
		without: map[string]string{
			"isCaller":    "about the one who asks, not the thread",
			"seedPending": "a step of starting over that ends with the next message. reseedPending says that a thread is to be started over",
		},
	},
	"ThreadSetup":       {resource: "thread.list", at: "items.setup"},
	"ThreadSetupStep":   {resource: "thread.list", at: "items.setup.steps", as: map[string]string{"status": "state", "refAt": "refCommittedAt"}},
	"ThreadSnoozeEvent": {resource: "thread.list", at: "items.snoozeEvent", as: map[string]string{"since": "snoozedAt", "kind": "target.kind"}},
	"ThreadMove":        {resource: "thread.list", at: "items.pendingMove"},
	"ApiRetry":          {resource: "thread.list", at: "items.retry"},
	"BackgroundShell":   {resource: "thread.list", at: "items.background.shells"},
	"LinkedPullRequest": {resource: "thread.list", at: "items.linkedPullRequests", as: map[string]string{"slug": "repo"}},
	// A removed thread is a row of the list with removedAt.
	"RemovedThread": {
		resource: "thread.list", at: "items",
		as: map[string]string{"reportStatus": "report.status", "reportSummary": "report.summary", "reportData": "report.data", "reportAt": "report.createdAt", "createdBy": "createdByThreadId"},
	},
	"FileMatch":     {resource: "file.match", at: "items", as: map[string]string{"isDir": "dir"}},
	"TextFileMatch": {resource: "file.search", at: "items", as: map[string]string{"lineCount": "lines.total", "lineCountCapped": "lines.more"}},
	"TextLineMatch": {resource: "file.search", at: "items.lines.items", as: map[string]string{"cutStart": "truncatedStart", "cutEnd": "truncatedEnd"}},
	"EmberStatus":   {resource: "ember.status"},
	"EmberTask":     {resource: "ember.task.list", at: "items", as: map[string]string{"doneAt": "endedAt"}},
	"EmberTaskThread": {resource: "ember.task.list", at: "items.thread", as: map[string]string{
		"descendantsTotal": "descendants.total", "reportStatus": "report.status", "reportSummary": "report.summary", "reportAt": "report.createdAt",
	}},
	"EmberRequest":          {resource: "ember.request.list", at: "items"},
	"EmberTimer":            {resource: "ember.task.list", at: "timers"},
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
	"DictationVocabulary": {
		resource: "dictation.vocabulary.list", as: map[string]string{"terms": "items"},
		without: map[string]string{"heartbeat": "keeps the app's stream open"},
	},
	"DictationTerm": {resource: "dictation.vocabulary.list", at: "items", as: map[string]string{"spelling": "term"}},
	"DictationSession": {
		resource: "dictation.status", at: "session",
		without: map[string]string{"clientId": "whether the words go to the app or to another one is the user's"},
	},
	"MemorySnapshot": {resource: "memory.list", as: map[string]string{"entries": "items"}, without: map[string]string{"version": "counts the changes, for a client that joins a read with a stream"}},
	"MemoryEntry":    {resource: "memory.list", at: "items", as: map[string]string{"created": "createdAt"}},
	"SearchEntry": {
		resource: "search.list", at: "items", as: map[string]string{"finishedAt": "endedAt", "status": "state"},
		without: map[string]string{"version": "counts the changes, for a client that joins a read with a stream"},
	},
	"AgentSearchHit":  {resource: "search.list", at: "items.hits", as: map[string]string{"itemCreatedAt": "createdAt"}},
	"AgentSearchStep": {resource: "search.list", at: "items.steps"},
	"UsageBucket":     {resource: "usage.get", at: "buckets"},
	"ThreadAgentRun": {
		resource: "thread.agents", at: "items",
		as: map[string]string{"totalTokens": "contextTokens", "status": "state"},
	},
	"ThreadSubscription": {resource: "thread.subscriptions", at: "items", as: map[string]string{"target": "target.kind", "targetId": "target.threadId"}},
	"McpServer":          {resource: "mcp.list", at: "items", as: map[string]string{"status": "state"}},
	"McpTool":            {resource: "mcp.list", at: "items.tools"},
	"SlashCommand":       {resource: "thread.commands.builtin", at: "items"},
	"MemberPlacement":    {resource: "thread.placement", at: "projects"},
	"SentPrompt":         {resource: "thread.search", at: "prompts.items", as: map[string]string{"sentAt": "createdAt"}},
	"SearchThreadName":   {resource: "thread.search", at: "threads.items"},
	"SearchThreadGroup":  {resource: "thread.search", at: "groups.items", as: map[string]string{"totalHits": "total", "hits": "items"}},
	"SearchHit": {
		resource: "thread.search", at: "groups.items.items",
		without: map[string]string{"threadId": "the group's"},
	},
	"ThreadCheckout": {
		resource: "worktree.list", at: "items",
		as: map[string]string{
			"projectId": "project", "isMain": "main", "current": "state", "missing": "state", "git": "state",
			"primary": "thread.primary", "worktreeMode": "thread.createdWorktree", "createdBranch": "thread.createdBranch", "moved": "thread.moved", "instructions": "thread.instructions",
		},
		without: map[string]string{"detached": "it has no branch", "projectName": "project.list has it by the project's id"},
	},
	// A kind of item has its text in the item's, and the rest in one object.
	"ThreadItem": {
		resource: "thread.read", at: "items",
		as: map[string]string{
			"userMessage": "message", "assistantText": "text", "thinking": "text", "toolCall": "tool", "permission": "request", "question": "request", "turnEnd": "turn",
			"error": "text", "commandOutput": "text", "html": "artifact",
		},
		without: map[string]string{"placedAfter": "the items come in that order"},
	},
	"UserMessageItem": {
		resource: "thread.read", at: "items.message",
		as:      map[string]string{"text": "thread.read items.text", "wakeJson": "wake"},
		without: map[string]string{"queued": "delivery says it"},
	},
	"AssistantTextItem": {resource: "thread.read", at: "items"},
	"ToolCallItem": {
		resource: "thread.read", at: "items.tool", as: map[string]string{"inputJson": "input", "resultJson": "result", "status": "state"},
		without: map[string]string{"isError": "state failed says it"},
	},
	"ThreadRequestItem": {
		resource: "thread.read", at: "items.request",
		as: map[string]string{"toolName": "tool", "inputJson": "input", "suggestionsJson": "allowForSession"},
	},
	"AppRequest": {
		resource: "thread.read", at: "items.request.app",
		without: map[string]string{"terminal": "the last lines and command line of the user's terminal that a thread asks to read, before the user lets it"},
	},
	"PassedUpQuestion": {resource: "thread.read", at: "items.request.passedUp", as: map[string]string{"fromThreadId": "threadId", "fromName": "name"}},
	"TurnEndItem": {
		resource: "thread.read", at: "items.turn",
		as: map[string]string{
			"costUsd": "sessionCostUsd", "turnCostUsd": "costUsd", "isError": "failed",
			"inputTokens": "usage.input", "outputTokens": "usage.output", "cacheReadTokens": "usage.cacheRead", "cacheWriteTokens": "usage.cacheWrite",
		},
	},
	"CompactionItem":    {resource: "thread.read", at: "items.compaction", as: map[string]string{"preTokens": "before", "postTokens": "after", "summary": "thread.read items.text"}},
	"NoteItem":          {resource: "thread.read", at: "items.note", as: map[string]string{"text": "thread.read items.text", "createdBy": "createdByThreadId"}},
	"ThreadMessageSent": {resource: "thread.read", at: "items.note.sent"},
	// It is an artifact's card, or a visual.
	"HtmlItem": {
		resource: "thread.read", at: "items.artifact",
		as:      map[string]string{"path": "files", "markup": "thread.read items.visual.markup"},
		without: map[string]string{"baseDir": "the paths are absolute", "thumbnail": "only cards from before v1.0.0 have one"},
	},
	"ThemeItem": {resource: "thread.read", at: "items.theme", as: map[string]string{"theme": "id"}},
	"Plugin":    {resource: "plugin.list", at: "items", as: map[string]string{"lastError": "error"}},
	"PluginSurface": {
		resource: "plugin.list", at: "items.surfaces",
		without: map[string]string{
			"available":         "it depends on what a window shows, and is false here for most",
			"unavailableReason": "as available",
			"unknown":           "as available",
		},
	},
	"PluginEnvironment": {
		resource: "plugin.list", at: "items.environment",
		as: map[string]string{"env": "variables"}, // never the values
	},
	"PluginIndexEntry": {
		resource: "plugin.search", at: "entries",
		without: map[string]string{"installed": "plugin.list has it by the same name"},
	},
	"PluginRegistry": {resource: "plugin.search", at: "registries"},
	"SettingsSnapshot": {
		resource: "settings.get", as: map[string]string{"values": "items.value"},
		without: map[string]string{"revision": "counts the changes, for a client that joins a read with a stream"},
	},
	"SettingField": {
		resource: "settings.get", at: "items",
		as: map[string]string{
			"secret": "hidden", "enumValues": "options.value", "enumLabels": "options.label", "enumDescriptions": "options.description",
			"enumExamples": "options.example", "enumReplaced": "replaced.replacement",
		},
	},
	"Backdrop":        {resource: "backdrop.list", at: "items"},
	"UpdateStatus":    {resource: "app.status", at: "update", as: map[string]string{"checking": "refreshing", "lastCheckedAt": "fetchedAt", "lastCheckError": "error"}},
	"Notification":    {resource: "notification.list", at: "items", as: map[string]string{"status": "state"}},
	"InstalledSkill":  {resource: "skill.list", at: "items", as: map[string]string{"lastUpdated": "updatedAt"}},
	"SkillEntry":      {resource: "skill.search", at: "items", as: map[string]string{"lastUpdated": "updatedAt"}},
	"SkillRegistry":   {resource: "skill.search", at: "marketplaces", as: map[string]string{"refreshedAt": "fetchedAt"}},
	"VersionResponse": {resource: "app.status"},
}

// private is what stays out for good.
var private = map[reason]map[string]string{
	secret: {
		"rpc Plugin.ListSecrets":   "the plugins' keys in the Keychain. A plugin has its own from the SDK",
		"verb plugin.secrets.list": "as Plugin.ListSecrets",
		"verb file.unsaved":        "what the user typed in the app's editor and did not save, theirs alone and often a key. file.stat tells that a file has some",
	},
	spoken: {
		"rpc Dictation.Session":          "the words of a dictation as they are heard, for the composer or the paste that they go to",
		"topic dictation.SessionEvent":   "as Dictation.Session",
		"rpc Dictation.LearnCorrections": "it answers the window with what a dictated text taught, from what the user said",
	},
	windowState: {
		"rpc Layout.Get":                 "the windows' spaces, panes and tabs",
		"rpc Ui.GetTheme":                "the colors a window shows. A page has them from its theme",
		"rpc Ui.WatchIntents":            "what the windows are to do",
		"rpc Ui.WatchShots":              "the pictures the app is to take",
		"topic command.IntentEvent":      "what the windows are to do",
		"topic layout.Event":             "as Layout.Get",
		"topic update.RelaunchRequested": "tells the windows to open again",
		"topic update.RestartRequested":  "tells the windows that the daemon restarts",
		"verb layout.get":                "as Layout.Get",
	},
	noView: {
		"topic search.Activity":      "the row of the sidebar, summed up from the searches that search.list has",
		"verb ember.reset.prepare":   "what a reset would clear, with the token for it. Only the user resets Ember, in Settings",
		"verb thread.snooze-options": "the window's Until menu, summed up from pr.list (the open pull requests' events) and plugin.list (the plugins' wake sources) for thread.snooze",
	},
	plumbing: {
		"rpc Command.List":                  "what a client can invoke. `code-foundry help` prints it",
		"rpc Command.Missing":               "why a name is not in Command.List; a page's cf.run gets the same words",
		"rpc Command.Watch":                 "how the command line follows a read: its command's --watch",
		"rpc Data.Watch":                    "how the command line watches a resource",
		"rpc Event.Watch":                   "the app's one stream of what the topics here say",
		"rpc Filesystem.PreviewFile":        "an address for the app's viewer. A page has file.url, and file.read gives the bytes",
		"rpc Filesystem.StreamFile":         "as Filesystem.PreviewFile, for video and audio",
		"rpc Health.Ping":                   "whether the daemon answers",
		"rpc Page.GetPage":                  "whether the app trusts a page, which the page does not decide",
		"rpc Page.HoldArtifact":             "keeps a page's grants while a window shows it",
		"rpc Page.PageStorage":              "what a page keeps for itself: cf.storage",
		"rpc Page.ProxyFetch":               "a page's own request: cf.fetch",
		"rpc Page.ReadArtifactResource":     "how a page reads a resource",
		"rpc Page.WatchArtifactResources":   "how a page watches resources",
		"rpc Plugin.ChangePageWatches":      "starts and ends those watches",
		"rpc Plugin.PagePreferences":        "what a plugin's page keeps for itself: its preferences",
		"rpc Plugin.ProxyFetch":             "a plugin page's own request",
		"rpc Plugin.SettlePageWatches":      "has those watches show what an action did before its page goes on",
		"rpc Plugin.ShotSurface":            "a picture of what a plugin draws",
		"rpc Plugin.WatchFrontendResources": "how a plugin's page watches resources",
		"rpc Plugin.WatchSurface":           "what a plugin itself draws",
		"topic page.Changed":                "tells the windows to load a page again",
		"topic page.StorageChanged":         "as Page.PageStorage",
		"verb data.list":                    "the resources that there are",
		"verb plugin.menu":                  "the plugin commands a thread's or pull request's menu offers: Command.List for that item",
		"verb data.read":                    "how the command line reads a resource",
		"verb data.watch":                   "how the command line watches a resource",
		"verb page.check":                   "draws a page once to see whether it works",
		"verb page.get":                     "as Page.GetPage",
	},
}

// same is the verbs that print what an rpc answers, whose entry then stands for both.
var same = map[string]string{
	"verb app.status":                "rpc Health.Version",
	"verb dictation.status":          "rpc Dictation.Watch",
	"verb dictation.vocabulary.list": "rpc Dictation.WatchVocabulary",
	"verb ember.followup.list":       "rpc Ember.WatchBoard",
	"verb ember.request.list":        "rpc Ember.WatchBoard",
	"verb ember.request.get":         "rpc Ember.WatchBoard",
	"verb ember.task.list":           "rpc Ember.WatchBoard",
	"verb ember.task.versions":       "rpc Ember.ListVersions",
	"verb memory.list":               "rpc Memory.Get",
	"verb plugin.list":               "rpc Plugin.List",
	"verb plugin.logs":               "rpc Plugin.Logs",
	"verb skill.list":                "rpc Skill.Installed",
	"verb thread.list":               "rpc Thread.List",
	"verb thread.read":               "rpc Thread.ListItems",
	"verb thread.search":             "rpc Thread.Search",
}

// changes are the rpcs that do something rather than tell something.
var changes = []string{
	"rpc Command.Invoke",
	"rpc Dictation.Accessibility", "rpc Dictation.Audio", "rpc Dictation.ComposerTarget", "rpc Dictation.Inputs", "rpc Dictation.MicDenied", "rpc Dictation.Start", "rpc Dictation.Stop",
	"rpc Event.SetClientState",
	"rpc Filesystem.WriteFile",
	"rpc Layout.Apply", "rpc Layout.SetViewport",
	"rpc Page.ApproveArtifactAction", "rpc Page.ArtifactCredential", "rpc Page.InvokeArtifactAction", "rpc Page.SetPageStorage",
	"rpc Plugin.Act", "rpc Plugin.CallFrontend", "rpc Plugin.PageCredential", "rpc Plugin.ReportPageErrors", "rpc Plugin.RequestPageBackend",
	"rpc Project.CleanupWorktrees", "rpc Project.Clone", "rpc Project.Register",
	"rpc Search.StartAgent", "rpc Search.Stop",
	"rpc Settings.ImportBackdrop", "rpc Settings.RemoveBackdrop", "rpc Settings.Update",
	"rpc Terminal.Resize", "rpc Terminal.Write",
	"rpc Thread.StageAttachment",
	"rpc Ui.PublishShot", "rpc Ui.PublishTheme", "rpc Ui.PublishThemeReport",
	"rpc Update.Check", "rpc Update.Download",
}
