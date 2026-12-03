package layout

import "slices"

// The next thread after a close (docs/notes/shell-model.md, "Linked surfaces": "Closing the last
// thread"; decisions in docs/notes/next-thread-after-close.md). When the user's close, snooze,
// archive or removal takes away the last thread open in a space, the window picks a thread to
// show next (the sidebar's order is the window's) and the op it runs names it as Next. The
// thread's tab then takes the closed tab's place: same pane, same place in the strip, in front
// when the closed tab was, and with its focus, so the pane neither closes nor moves and no New
// thread composer shows in between. Its remembered set comes back as any open brings it back.
//
// Next is ignored, and the op does what it does without it, while another thread's own tab is
// still open in the space (the focus returns there as always), and when Next cannot open there:
// it lives in another space, is open already, or is snoozed.

// nextFits reports whether thread next can take the place of the closing threads' tab in space
// sp: no other thread's own tab is open there, and next lives in sp, has no tab open and is
// not snoozed.
func (t *tx) nextFits(sp *Space, closing []string, next string) bool {
	if next == "" || slices.Contains(closing, next) || t.st.SpaceOf(next) != sp.ID || threadTabID(t.st, next) != "" || t.snoozed(next) {
		return false
	}
	for _, p := range Panes(sp.Root) {
		for _, tb := range p.Tabs {
			if tb.Kind == "thread" && !slices.Contains(closing, tb.Thread) {
				return false
			}
		}
	}
	return true
}

// nextInPlace puts thread next's tab in place of tab id in pane p: at its place in the strip,
// active when it was, and in its place in the focus history, so a focused tab's pane keeps the
// focus. Tab id is then out of the layout (the caller forgets nothing more). Next's remembered
// set comes back beside it (restore), reported in res with Next.
func (t *tx) nextInPlace(sp *Space, p *Node, id, next string, w, h float64, res *Result) error {
	tb := &Tab{Kind: "thread", Thread: next}
	if _, err := t.prepare(sp, tb); err != nil {
		return err
	}
	i := p.TabIndex(id)
	p.Tabs[i] = tb
	if p.Active == id || p.Active == "" {
		p.Active = tb.ID
	}
	if k := slices.Index(sp.MRU, id); k >= 0 {
		sp.MRU[k] = tb.ID
	}
	return t.nextOpened(sp, tb, w, h, res)
}

// nextOpened finishes next's tab tb just put in place: the snooze's place is old news, its
// remembered set and its quick terminal come back, and res names it.
func (t *tx) nextOpened(sp *Space, tb *Tab, w, h float64, res *Result) error {
	if ts := t.st.Threads[tb.Thread]; ts != nil {
		ts.SnoozedTab = nil
	}
	res.Next = tb.Thread
	if err := t.restore(sp, tb.Thread, w, h, res); err != nil {
		return err
	}
	t.freshQuick(tb.Thread, res)
	return nil
}

// closeForNext is close_thread given Next: thread's tab id closes with its linked tabs as
// closeThread closes it, and Next's tab takes its place. It reports false, having changed
// nothing, when Next does not fit (nextFits).
func (t *tx) closeForNext(thread, id, next string, w, h float64, record bool) (Result, bool, error) {
	sp, p, tb := t.st.FindTab(id)
	if !t.nextFits(sp, []string{thread}, next) {
		return Result{}, false, nil
	}
	// Next's tab takes the place, so it counts as open: a linked tab it owns stays (owners.go).
	kept := t.putAway(sp, thread, p.ID, w, h, going{closing: []string{thread}, opening: next})
	_, p, _ = t.st.FindTab(id)
	if record {
		recordTab(sp, p, tb)
	}
	res := Result{Space: sp.ID, Pane: p.ID, Tab: id, Closed: []*Tab{tb}, Kept: kept}
	return res, true, t.nextInPlace(sp, p, id, next, w, h, &res)
}

// paneForNext is close_pane's end given Next: pane p's tabs (its threads' linked tabs already
// put away) all close, and Next's tab is the pane's one tab, so the pane stays where it is. In
// the focus history it takes the place of the pane's most recent tab. It returns the tabs closed.
func (t *tx) paneForNext(sp *Space, p *Node, next string, w, h float64, res *Result) ([]*Tab, error) {
	closed := p.Tabs
	tb := &Tab{Kind: "thread", Thread: next}
	p.Tabs, p.Active = nil, ""
	if _, err := t.prepare(sp, tb); err != nil {
		return nil, err
	}
	p.Tabs, p.Active = []*Tab{tb}, tb.ID
	k := slices.IndexFunc(sp.MRU, func(m string) bool {
		return slices.ContainsFunc(closed, func(c *Tab) bool { return c.ID == m })
	})
	ids := make([]string, len(closed))
	for i, c := range closed {
		ids[i] = c.ID
	}
	if k >= 0 {
		sp.MRU[k] = tb.ID
	}
	forget(sp, ids...)
	return closed, t.nextOpened(sp, tb, w, h, res)
}

// ThreadTab is the id of thread's own tab in st, or "" when it is not open.
func ThreadTab(st *State, thread string) string { return threadTabID(st, thread) }
