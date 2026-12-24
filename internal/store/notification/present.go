package notification

import "maps"

// Present is the action as this version names it. The bell keeps an action as its source
// posted it, and the daemon's GitHub notifications of earlier versions name the repository
// repo-slug, and a review to start without a clone no-clone. Before 1.0.0 Open PR was
// view.open.pr, and a review was pr.task's kind review-request (no card was the old kind
// review, which is changes now). Every read and every run sees the names of now; the database
// keeps what it has, so nothing is migrated. A plugin's card of an earlier version named the
// plugin of Restart and Update name; it is plugin now.
func (a Action) Present(source string) Action {
	if source == SourcePlugins && a.Kind == KindCommand {
		return a.presentPlugin()
	}
	if source != SourceGitHub || a.Kind != KindCommand {
		return a
	}
	repo, slug := a.Args["repo-slug"]
	noClone, clone := a.Args["no-clone"]
	oldOpen, oldReview := a.Command == "view.open.pr", a.Command == "pr.task" && a.Args["kind"] == "review-request"
	if !slug && !clone && !oldOpen && !oldReview {
		return a
	}
	a.Args = maps.Clone(a.Args)
	if oldOpen {
		a.Command = "pr.open"
	}
	if oldReview {
		a.Args["kind"] = "review"
	}
	delete(a.Args, "repo-slug")
	delete(a.Args, "no-clone")
	if _, named := a.Args["repo"]; slug && !named {
		a.Args["repo"] = repo
	}
	if _, named := a.Args["clone"]; noClone == "true" && !named {
		a.Args["clone"] = "false"
	}
	return a
}

// presentPlugin is a plugin card's action with its plugin as plugin.restart and plugin.update
// take it now.
func (a Action) presentPlugin() Action {
	name, old := a.Args["name"]
	if !old || a.Command != "plugin.restart" && a.Command != "plugin.update" {
		return a
	}
	a.Args = maps.Clone(a.Args)
	delete(a.Args, "name")
	if _, named := a.Args["plugin"]; !named {
		a.Args["plugin"] = name
	}
	return a
}

// Present is n with each action as this version names it (Action.Present).
func (n Notification) Present() Notification {
	if len(n.Actions) == 0 {
		return n
	}
	actions := make([]Action, len(n.Actions))
	for i, a := range n.Actions {
		actions[i] = a.Present(n.Source)
	}
	n.Actions = actions
	return n
}
