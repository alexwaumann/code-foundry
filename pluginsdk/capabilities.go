package pluginsdk

// Capability groups operations for user consent. Commands and Events are
// shared. PageOnly lists operations restricted to the frontend-only runtime.
type Capability struct {
	Name, Description string
	Commands, Events  []string
	PageOnly          []string
}

// Capabilities returns an independent copy of the public catalog in consent
// order. Map exact operations here. A new kind of authority needs a new scope.
func Capabilities() []Capability {
	return []Capability{
		{
			Name: "pr.read", Description: "read pull requests, branches, files, reviews and checks, and open related links",
			Commands: []string{"pr.checks", "pr.refresh"},
			PageOnly: []string{
				"pr.viewer", "pr.dashboard", "pr.branch", "pr.detail", "pr.reviewers",
				"pr.diff", "pr.file", "pr.image", "pr.show", "pr.diff.show", "pr.search.open",
				"pr.github.open", "pr.link.open", "pr.link.copy", "pr.branch.copy",
			},
			Events: []string{"gh"},
		},
		{
			Name: "pr.review", Description: "comment, submit reviews and request reviewers",
			Commands: []string{"pr.comment", "pr.review", "pr.review.request"},
		},
		{
			Name: "pr.manage", Description: "edit checklists, change PR status, merge, enable auto-merge, revert and delete merged branches",
			Commands: []string{"pr.draft", "pr.ready", "pr.close", "pr.reopen", "pr.checkbox", "pr.merge", "pr.auto-merge", "pr.revert"},
		},
		{
			Name: "pr.tasks", Description: "open dialogs to link threads or start agent tasks for pull requests",
			PageOnly: []string{"pr.thread.ask", "pr.thread.explain", "pr.thread.fix", "pr.thread.link", "pr.thread.task"},
		},
		{
			Name: "threads.read", Description: "read thread details, activity, pending questions and permission requests",
			Commands: []string{"thread.list", "thread.get"},
			PageOnly: []string{"thread.open"},
			Events:   []string{"threads", "thread"},
		},
		{
			Name: "threads.manage", Description: "rename, pin and archive threads",
			Commands: []string{"thread.rename", "thread.pin", "thread.archive"},
		},
		{
			Name: "projects.read", Description: "read projects, workspaces, worktrees, Git activity and project runs",
			Commands: []string{"project.list", "workspace.list"},
			Events:   []string{"project", "workspace", "gitops", "action"},
		},
		{
			Name: "terminals.open", Description: "open terminals and manage links to this plugin's task terminals",
			PageOnly: []string{"terminal.new"},
			Commands: []string{string(CompanionStatus), string(CompanionOpen), string(CompanionFocus), string(CompanionDetach)},
		},
		{
			Name: BackgroundActive, Description: "keep open tabs active in the background to receive updates",
		},
		{
			Name: "app.read", Description: "read settings, update and plugin activity",
			Events: []string{"settings", "update", "plugin"},
		},
	}
}
