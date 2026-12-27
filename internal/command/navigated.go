package command

import "github.com/alexwaumann/code-foundry/pluginsdk/pageapi"

// navigated is res as a page's navigation gives it (pageapi.NavigationResult), and, for the app's
// window alone, the tab that it is about when that took the user's focus, with the layout's
// revision that has it there: the window moves the keyboard into that tab's page once its layout
// holds the revision, and into no other. An open that finds its tab in front changes nothing, and
// the revision is the layout's as it is. Neither is in a public answer (Result.LayoutTab): a page,
// a plugin, a thread and --json get the JSON alone.
func navigated(res Result, existing, focused bool, tab string, rev uint64) Result {
	res.JSON = pageapi.NavigationResult{Existing: existing, Focused: focused}
	if focused && tab != "" {
		res.LayoutRevision, res.LayoutTab = int64(rev), tab
	}
	return res
}

// navigatedPanel is navigated for an item verb's tab (PanelResult), which tests read in res.panel.
func navigatedPanel(res Result, r PanelResult) Result {
	res = navigated(res, r.Existing, r.TabFocused, r.Tab, r.rev)
	res.panel = &r
	return res
}
