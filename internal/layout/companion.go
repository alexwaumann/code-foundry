package layout

import "fmt"

// The link is a digest scoped to the installed plugin, surface and task.
// It follows the tab through moves and terminal resets. It is not a tab key.
const (
	CompanionParam       = "companion"
	CompanionPluginParam = "companionPlugin"
)

// FindCompanion includes a running terminal put away with its thread.
// A placeholder awaiting a fresh shell has no surviving terminal to focus.
func FindCompanion(st *State, link string) (tab *Tab, hidden bool) {
	match := func(tb *Tab) bool {
		return link != "" && tb != nil && tb.Kind == "terminal" && tb.Params[CompanionParam] == link
	}
	for _, sp := range st.Spaces {
		for _, pane := range Panes(sp.Root) {
			for _, tb := range pane.Tabs {
				if match(tb) {
					return tb, false
				}
			}
		}
	}
	for _, ts := range st.Threads {
		if ts.Remembered == nil {
			continue
		}
		for _, rt := range ts.Remembered.Tabs {
			if rt.Fresh == nil && match(rt.Tab) {
				return rt.Tab, true
			}
		}
	}
	return nil, false
}

// Resolve the link inside the layout transaction. A delayed request cannot
// focus a detached tab or overwrite the terminal ID from a concurrent reset.
func (t *tx) resumeCompanion(link string, w, h float64) (Result, error) {
	tb, hidden := FindCompanion(t.st, link)
	if tb == nil {
		return Result{}, fmt.Errorf("no linked terminal: %w", ErrNotFound)
	}
	if !hidden {
		return (&FocusTab{Tab: tb.ID}).apply(t)
	}
	// OpenSurface removes the corresponding remembered entry by key.
	if ts := t.st.Threads[tb.Thread]; ts != nil && ts.Snoozed {
		return Result{}, fmt.Errorf("wake the thread first: %w", ErrFailedPrecondition)
	}
	reopen := tb.Clone()
	reopen.ID = ""
	return (&OpenSurface{Tab: reopen, Focus: true, W: w, H: h}).apply(t)
}

func (t *tx) detachCompanion(link string) (Result, error) {
	tb, _ := FindCompanion(t.st, link)
	if tb == nil {
		return Result{}, fmt.Errorf("no linked terminal: %w", ErrNotFound)
	}
	delete(tb.Params, CompanionParam)
	delete(tb.Params, CompanionPluginParam)
	return Result{}, nil
}
