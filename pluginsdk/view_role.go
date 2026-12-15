package pluginsdk

import "slices"

// ViewRole is one of the app's own views that a surface can draw in place of the original,
// when the user chooses it in Settings.
type ViewRole struct {
	// Name is what the surface's provides says.
	Name string
	// Scope is the scope the surface must have: what one instance of the view shows.
	Scope string
	// Setting is the key of the setting that holds the user's choice: the chosen surface's
	// kind (plugin.<plugin>.<surface>), or nothing for the original.
	Setting string
	// Title and Description are the setting's, as Settings shows them.
	Title, Description string
}

// ViewRoles is the one declaration of the replaceable views. The manifest validation, the
// settings (internal/store/settings) and the frontend (cmd/viewrolegen) all read it, so a new
// view is an entry here and the place in the app that draws it (DefaultView). Settings lists
// them in this order. A name or a setting that has shipped never changes: manifests and
// settings files hold them.
var ViewRoles = []ViewRole{
	{
		Name: ViewPullRequests, Scope: ScopeGlobal, Setting: "plugins.pull_requests_view",
		Title: "Pull requests dashboard", Description: "The queue of pull requests you authored or need to review.",
	},
	{
		Name: ViewPullRequest, Scope: ScopePR, Setting: "plugins.pull_request_view",
		Title: "Pull request details", Description: "The overview and activity for an individual pull request.",
	},
	{
		Name: ViewFile, Scope: ScopeFile, Setting: "plugins.file_view",
		Title: "File viewer", Description: "How an open file is shown. Editing and HTML pages stay with Code Foundry.",
	},
}

// ViewRoleNamed is the role a surface's provides names.
func ViewRoleNamed(name string) (ViewRole, bool) {
	i := slices.IndexFunc(ViewRoles, func(r ViewRole) bool { return r.Name == name })
	if i < 0 {
		return ViewRole{}, false
	}
	return ViewRoles[i], true
}
