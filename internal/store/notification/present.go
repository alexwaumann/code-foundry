package notification

import "maps"

// Present is the action as this version names it. The bell keeps an action as its source
// posted it, and the daemon's GitHub notifications from before the pull request commands took
// --repo name the repository repo-slug. Every read and every run sees repo; the database keeps
// what it has, so nothing is migrated.
func (a Action) Present(source string) Action {
	repo, ok := a.Args["repo-slug"]
	if source != SourceGitHub || a.Kind != KindCommand || !ok {
		return a
	}
	a.Args = maps.Clone(a.Args)
	delete(a.Args, "repo-slug")
	if _, named := a.Args["repo"]; !named {
		a.Args["repo"] = repo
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
