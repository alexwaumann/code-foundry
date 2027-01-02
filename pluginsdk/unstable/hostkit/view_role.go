package hostkit

import (
	"maps"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Views which can be provided by a surface without a when clause: what its provides says.
const (
	ViewPRs       = "prs"
	ViewPR        = "pr"
	ViewFile      = "file"
	ViewDiff      = "diff"
	ViewProjects  = "projects"
	ViewProject   = "project"
	ViewWorkspace = "workspace"
)

// ViewRole is one of the app's own views that a surface can draw in place of the original,
// when the user chooses it in Settings.
type ViewRole struct {
	// Name is what the surface's provides says.
	Name string
	// Scopes are what one instance of the view shows. A surface that provides the role has one
	// of them, and takes the targets of each: the diff of a checkout and of a pull request are
	// one view, with two kinds of tab.
	Scopes []pageapi.PluginScope
	// Setting is the key of the setting that holds the user's choice: the chosen surface's
	// kind (plugin.<plugin>.<surface>), or nothing for the original.
	Setting string
	// Title and Description are the setting's, as Settings shows them.
	Title, Description string
	// Opens is the app's command that opens the view. A surface that is the view's built-in has
	// no tab or show command of its own: this command opens it.
	Opens string
	// Reuse: a page that draws the view can be given another target while it is open, and
	// follows what reference/views.md of the plugin skill says about that. It is a promise of
	// every page with this role, so a role gains it only in a breaking release.
	Reuse bool
	// Keeps are, by the scope of the target, the members of the page's location that the tab
	// keeps, and the page may set (cfView.setLocation). The place in the app that draws the view
	// checks the values.
	Keeps map[pageapi.PluginScope][]string
	// Family names the roles that one tab moves between: a page of one plugin that draws two of
	// them is handed the next target as it would be within one role, so a move between them is no
	// new page. "" is a family of its own.
	Family string
}

// KeptKinds are the kinds of target that Keeps has members for: the role's scopes in their order,
// then the others by name, such as a Gallery tab's.
func (r ViewRole) KeptKinds() []pageapi.PluginScope {
	var kinds, more []pageapi.PluginScope
	for _, s := range r.Scopes {
		if len(r.Keeps[s]) > 0 {
			kinds = append(kinds, s)
		}
	}
	for s, k := range r.Keeps {
		if len(k) > 0 && !slices.Contains(r.Scopes, s) {
			more = append(more, s)
		}
	}
	slices.Sort(more)
	return append(kinds, more...)
}

// ViewRoles is the one declaration of the replaceable views. The manifest validation, the
// settings (internal/store/settings), the plugin skill and the frontend (cmd/viewrolegen) all
// read it, so a new view is an entry here and the place in the app that draws it (DefaultView).
// Settings lists them in this order. A name or a setting that has shipped never changes:
// manifests and settings files hold them.
func ViewRoles() []ViewRole {
	out := slices.Clone(viewRoles)
	for i := range out {
		out[i].Scopes = slices.Clone(out[i].Scopes)
		out[i].Keeps = maps.Clone(out[i].Keeps)
		for scope, keeps := range out[i].Keeps {
			out[i].Keeps[scope] = slices.Clone(keeps)
		}
	}
	return out
}

var viewRoles = []ViewRole{
	{
		Name: ViewPRs, Opens: "pr.dashboard.open", Scopes: []pageapi.PluginScope{"global"}, Setting: "plugins.pull_requests_view",
		Title: "Pull requests dashboard", Description: "The queue of pull requests you authored or need to review.",
	},
	{
		Name: ViewPR, Opens: "pr.open", Scopes: []pageapi.PluginScope{"pr"}, Setting: "plugins.pull_request_view",
		Title: "Pull request details", Description: "The overview and activity for an individual pull request.",
		Reuse: true,
	},
	{
		Name: ViewFile, Opens: "file.open", Scopes: []pageapi.PluginScope{"file"}, Setting: "plugins.file_view",
		Title: "File viewer", Description: "How an open file is shown and edited. HTML pages shown Rendered stay with Code Foundry.",
		// A page sets ask only to null: the user dismissed the thread's request (pageLocation.ts).
		// A Gallery tab (target gallery:<tab>, for a surface with gallery) keeps the image open,
		// and shows it only while it is one of the tab's (GalleryView.tsx).
		Reuse: true, Keeps: map[pageapi.PluginScope][]string{"file": {"ask"}, "gallery": {"path"}},
	},
	{
		Name: ViewDiff, Opens: "diff.open", Scopes: []pageapi.PluginScope{"worktree", "pr"}, Setting: "plugins.diff_view",
		Title: "Diff viewer", Description: "How the changes in a checkout or a pull request are shown.",
		Reuse: true, Keeps: map[pageapi.PluginScope][]string{"worktree": {"base", "head", "path", "oldPath", "commit"}, "pr": {"path"}},
	},
	// The Projects tab: one per space, which shows the index, a project's page or a workspace's
	// as its params say (ProjectsTab.tsx), each drawn by the plugin chosen for it.
	{
		Name: ViewProjects, Opens: "project.open", Scopes: []pageapi.PluginScope{"global"}, Setting: "plugins.projects_view",
		Title: "Projects", Description: "Every project and workspace, with what needs a look.",
		Reuse: true, Family: "projects",
	},
	{
		Name: ViewProject, Opens: "project.open", Scopes: []pageapi.PluginScope{"project"}, Setting: "plugins.project_view",
		Title: "Project page", Description: "A project's page: its checkouts, worktrees and details.",
		// A page sets worktree only to null: its cursor reached the row that project.open
		// --worktree asked for (pageLocation.ts).
		Reuse: true, Family: "projects", Keeps: map[pageapi.PluginScope][]string{"project": {"worktree"}},
	},
	{
		Name: ViewWorkspace, Opens: "workspace.open", Scopes: []pageapi.PluginScope{"workspace"}, Setting: "plugins.workspace_view",
		Title: "Workspace page", Description: "A workspace's page: its projects, threads and instructions.",
		Reuse: true, Family: "projects",
	},
}

// ViewRoleNamed is the role a surface's provides names.
func ViewRoleNamed(name string) (ViewRole, bool) {
	i := slices.IndexFunc(viewRoles, func(r ViewRole) bool { return r.Name == name })
	if i < 0 {
		return ViewRole{}, false
	}
	return viewRoles[i], true
}
