package notification

import "maps"

// Present is the action as this version names it. The bell keeps an action as its source
// posted it, and the daemon's GitHub notifications of earlier versions name the repository
// repo-slug, and a review to start without a clone no-clone. Every read and every run sees repo
// and clone; the database keeps what it has, so nothing is migrated.
func (a Action) Present(source string) Action {
	if source != SourceGitHub || a.Kind != KindCommand {
		return a
	}
	repo, slug := a.Args["repo-slug"]
	noClone, clone := a.Args["no-clone"]
	if !slug && !clone {
		return a
	}
	a.Args = maps.Clone(a.Args)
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
