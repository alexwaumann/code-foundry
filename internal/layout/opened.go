package layout

import (
	"maps"
	"slices"
)

// Tabs a thread opens while it is not on screen (docs/notes/shell-model.md, "Linked surfaces").
// The user is in another thread then, and a tab of this one appearing there has nothing to do
// with what they are doing. So nothing in the window changes: the tab joins the thread's
// remembered set, with no place (RememberedTab.Pane empty), and is listed in
// ThreadState.Opened. Once the thread is on screen, the op that brought it there ends by
// placing its Opened tabs by the rules (showOpened), as if each was opened just then. The
// thread is not told: its tab is open as far as it knows, and tab.close, tab.rename, tab.move
// and tab.focus take its id.

// OpenedTab is one tab a thread opened while it was not on screen: a remembered tab to place, or
// an open tab to bring to the front of its pane.
type OpenedTab struct {
	Tab string `json:"tab"`
	// Pane is the pane the call named, used while it is there and can take the tab.
	Pane string `json:"pane,omitempty"`
}

// onScreen reports whether the user sees thread: its tab is in the current space, in a pane
// that is not collapsed, and is the pane's active tab or is behind a linked tab it owns (a pane
// area with no room beside it: rule 6).
func (t *tx) onScreen(thread string) bool {
	sp, p, tb := t.st.FindTab(threadTabID(t.st, thread))
	if tb == nil || sp.ID != t.st.CurrentSpace || p.Collapsed {
		return false
	}
	act := p.ActiveTab()
	return act == tb || act != nil && act.IsLinked() && slices.Contains(t.owners(act.Thread), thread)
}

// ownerOnScreen is the nearest owner of thread's linked tabs (owners.go) that is on screen, or "".
func (t *tx) ownerOnScreen(thread string) string {
	for _, o := range t.owners(thread) {
		if t.onScreen(o) {
			return o
		}
	}
	return ""
}

// openLater is open_surface for a thread that is not on screen: linked tab tb opens once it is.
// An open tab of the same identity takes the params now and comes to the front then. By is the
// thread that asked, when the tab is another's: the tab shows when either is on screen.
func (t *tx) openLater(sp *Space, tb *Tab, merge bool, pane, by string) (Result, error) {
	k, key, err := Identify(tb)
	if err != nil {
		return Result{}, err
	}
	same := t.sameTab(sp, k, key, "")
	open := same != nil
	if !open {
		same = t.rememberedTab(tb.Thread, key)
	}
	if merge {
		mergeTab(same, tb)
	}
	var res Result
	switch {
	case same != nil:
		carryOver(same, tb)
		takeRequest(same, tb)
		res = Result{Space: sp.ID, Tab: same.ID}
		if open {
			osp, p, _ := t.st.FindTab(same.ID)
			res.Space, res.Pane, res.Rule = osp.ID, p.ID, "1"
		}
		if open || t.isOpened(same.ID) {
			res.Existing, res.ExistingThread = true, same.Thread
		}
	default:
		tb.Key, tb.Preview = key, false
		if !k.Renameable {
			tb.Name = ""
		}
		tb.ID = t.newID("t-")
		ts := threadState(t.st, tb.Thread)
		if ts.Remembered == nil {
			ts.Remembered = &Remembered{}
		}
		ts.Remembered.Tabs = append(ts.Remembered.Tabs, RememberedTab{Tab: tb})
		res = Result{Space: sp.ID, Tab: tb.ID}
	}
	t.forgetOpened(res.Tab)
	askers := []string{tb.Thread}
	if !slices.Contains(t.owners(tb.Thread), by) {
		askers = append(askers, by)
	}
	for _, th := range askers {
		ts := threadState(t.st, th)
		ts.Opened = append(ts.Opened, OpenedTab{Tab: res.Tab, Pane: pane})
	}
	return res, nil
}

// showOpened places every Opened tab of a thread that is on screen, or whose lead is: in the
// order they were opened, so the newest is in front in its pane, with the focus left where it
// is. A snoozed thread's wait for it to wake, as its remembered set does (preview.go). ApplyWith
// runs it at the end of every op.
func (t *tx) showOpened(res *Result) {
	if !t.anyOpened() {
		return
	}
	t.dropGone()
	placed := false
	for _, id := range slices.Sorted(maps.Keys(t.st.Threads)) {
		ts := t.st.Threads[id]
		if ts == nil || len(ts.Opened) == 0 || ts.Snoozed {
			continue
		}
		lead := t.ownerOnScreen(id)
		if lead == "" {
			continue
		}
		sp, p, _ := t.st.FindTab(threadTabID(t.st, lead))
		pane, front := p.ID, p.Active
		for _, o := range slices.Clone(ts.Opened) {
			t.forgetOpened(o.Tab)
			if osp, op, _ := t.st.FindTab(o.Tab); op != nil {
				t.show(osp, op, o.Tab, false)
				continue
			}
			if r, err := t.placeOpened(sp, o, lead); err == nil {
				res.Placed = append(res.Placed, r.Tab)
			}
		}
		// What landed in the thread's own pane waits behind it.
		if _, p := t.st.FindPane(pane); p != nil && p.TabIndex(front) >= 0 {
			p.Active = front
		}
		placed = true
	}
	if placed {
		t.finish()
	}
}

// placeOpened takes o's tab out of the remembered set it is in and opens it in space sp by the
// rules, measured from its own thread's pane, or from lead's when that thread is not open there.
func (t *tx) placeOpened(sp *Space, o OpenedTab, lead string) (Result, error) {
	tb := t.takeRemembered(o.Tab)
	if tb == nil {
		return Result{}, ErrNotFound
	}
	w, h := viewport(t.opts.W, t.opts.H)
	var chosen *Node
	if p := paneByID(sp, o.Pane); p != nil && canTake(sp, p, w, h, tb) {
		chosen = p
	}
	anchor := tb.Thread
	if asp, _, _ := t.st.FindTab(threadTabID(t.st, anchor)); asp != sp {
		anchor = lead
	}
	r, err := t.placeBy(sp, chosen, tb, false, w, h, anchor)
	if err != nil {
		// No rule refuses a tab that was checked when it was opened; should one, it stays with
		// its thread and comes back when the thread opens again.
		ts := threadState(t.st, tb.Thread)
		if ts.Remembered == nil {
			ts.Remembered = &Remembered{}
		}
		ts.Remembered.Tabs = append(ts.Remembered.Tabs, RememberedTab{Tab: tb})
	}
	return r, err
}

// bringOut opens an Opened tab now, whoever is on screen, for an op that says where it goes or
// gives it the focus. It reports whether id was one.
func (t *tx) bringOut(id string) bool {
	tb := t.st.OpenedTab(id)
	if tb == nil {
		return false
	}
	sp := t.st.Space(t.st.SpaceOf(tb.Thread))
	actives := map[string]string{}
	for _, p := range Panes(sp.Root) {
		actives[p.ID] = p.Active
	}
	t.forgetOpened(id)
	if _, err := t.placeOpened(sp, OpenedTab{Tab: id}, tb.Thread); err != nil {
		return false
	}
	if _, p, _ := t.st.FindTab(id); p != nil && actives[p.ID] != "" {
		p.Active = actives[p.ID]
	}
	return true
}

// tabAnywhere is tab id, open or opened by a thread that is not on screen, with where it is.
func (t *tx) tabAnywhere(id string) (Result, *Tab, error) {
	if tb := t.st.OpenedTab(id); tb != nil {
		return Result{Space: t.st.SpaceOf(tb.Thread), Tab: tb.ID}, tb, nil
	}
	sp, p, tb, err := t.tab(id)
	if err != nil {
		return Result{}, nil, err
	}
	return Result{Space: sp.ID, Pane: p.ID, Tab: tb.ID}, tb, nil
}

// OpenedTab is the tab with that id that a thread opened while it was not on screen and that is
// in no pane yet, or nil.
func (st *State) OpenedTab(id string) *Tab {
	if _, _, tb := st.FindTab(id); tb != nil {
		return nil
	}
	for _, ts := range st.Threads {
		if !slices.ContainsFunc(ts.Opened, func(o OpenedTab) bool { return o.Tab == id }) {
			continue
		}
		for _, of := range st.Threads {
			if of.Remembered == nil {
				continue
			}
			for _, rt := range of.Remembered.Tabs {
				if rt.Tab.ID == id {
					return rt.Tab
				}
			}
		}
	}
	return nil
}

// isOpened reports whether a thread opened tab id while it was not on screen, and has not been
// on screen since.
func (t *tx) isOpened(id string) bool {
	for _, ts := range t.st.Threads {
		if slices.ContainsFunc(ts.Opened, func(o OpenedTab) bool { return o.Tab == id }) {
			return true
		}
	}
	return false
}

func (t *tx) anyOpened() bool {
	for _, ts := range t.st.Threads {
		if len(ts.Opened) > 0 {
			return true
		}
	}
	return false
}

// forgetOpened takes tab id off every thread's Opened.
func (t *tx) forgetOpened(id string) {
	t.keepOpened(func(tab string) bool { return tab != id })
}

// dropGone takes off every thread's Opened the tabs that are neither open nor remembered any
// more: closed, or ended with their thread or their terminal.
func (t *tx) dropGone() {
	have := map[string]bool{}
	for _, sp := range t.st.Spaces {
		for _, p := range Panes(sp.Root) {
			for _, tb := range p.Tabs {
				have[tb.ID] = true
			}
		}
	}
	for _, ts := range t.st.Threads {
		if ts.Remembered != nil {
			for _, rt := range ts.Remembered.Tabs {
				have[rt.Tab.ID] = true
			}
		}
	}
	t.keepOpened(func(tab string) bool { return have[tab] })
}

func (t *tx) keepOpened(keep func(tab string) bool) {
	for _, id := range slices.Sorted(maps.Keys(t.st.Threads)) {
		ts := t.st.Threads[id]
		if len(ts.Opened) == 0 {
			continue
		}
		ts.Opened = slices.DeleteFunc(ts.Opened, func(o OpenedTab) bool { return !keep(o.Tab) })
		if len(ts.Opened) == 0 {
			ts.Opened = nil
			prune(t.st, id)
		}
	}
}

// rememberedTab is thread's remembered tab with that key, in whichever set holds it (its own, or
// that of a thread up its creator chain), or nil.
func (t *tx) rememberedTab(thread, key string) *Tab {
	for _, id := range slices.Sorted(maps.Keys(t.st.Threads)) {
		ts := t.st.Threads[id]
		if ts.Remembered == nil {
			continue
		}
		for _, rt := range ts.Remembered.Tabs {
			if rt.Tab.Thread != thread {
				continue
			}
			if _, k, err := Identify(rt.Tab); err == nil && k == key {
				return rt.Tab
			}
		}
	}
	return nil
}

// takeRemembered takes the remembered tab with that id out of the set it is in, or returns nil.
func (t *tx) takeRemembered(id string) *Tab {
	for _, th := range slices.Sorted(maps.Keys(t.st.Threads)) {
		ts := t.st.Threads[th]
		if ts.Remembered == nil {
			continue
		}
		i := slices.IndexFunc(ts.Remembered.Tabs, func(rt RememberedTab) bool { return rt.Tab.ID == id })
		if i < 0 {
			continue
		}
		tb := ts.Remembered.Tabs[i].Tab
		ts.Remembered.Tabs = slices.Delete(ts.Remembered.Tabs, i, i+1)
		if len(ts.Remembered.Tabs) == 0 {
			ts.Remembered = nil
			prune(t.st, th)
		}
		return tb
	}
	return nil
}
