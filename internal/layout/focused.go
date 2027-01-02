package layout

// FocusedThread is the thread whose own tab (kind "thread") is the active tab of the
// focused pane of the current space: the thread the user looks at in the window. ""
// when that tab is anything else, or there is none.
func FocusedThread(st *State) string {
	if tb := FocusedTab(st); tb != nil && tb.Kind == "thread" {
		return tb.Thread
	}
	return ""
}

// FocusedTab is the active tab of the current space's focused pane: the tab the user's focus is
// on. Nil when there is none.
func FocusedTab(st *State) *Tab {
	if st == nil {
		return nil
	}
	sp := st.Space(st.CurrentSpace)
	if sp == nil {
		return nil
	}
	for _, p := range Panes(sp.Root) {
		if p.ID == sp.Focus {
			return p.ActiveTab()
		}
	}
	return nil
}
