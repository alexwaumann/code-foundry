package layout

import "slices"

// Ownership of linked tabs (docs/notes/shell-model.md, "Linked surfaces"; decisions in
// docs/notes/linked-tabs-ownership.md). A linked tab's owners are its own thread and every
// thread up that thread's creator chain (Options.Creators): a child's diff is its lead's too.
// The stored link (Tab.Thread) stays the thread that opened it. When thread tabs close in a
// space, a linked tab there closes with them when, after the close, no owner of it has its own
// tab open in that space; it joins the remembered set of the nearest of its owners that closed.

// owners is thread followed by its creators, nearest first, up Options.Creators: the chain stops
// at a thread with no creator (or one the map does not name, a removed creator: that thread is
// then its own lead) and at a creator already on it (a cycle).
func (t *tx) owners(thread string) []string {
	chain := []string{thread}
	for up := t.opts.Creators[thread]; up != "" && !slices.Contains(chain, up); up = t.opts.Creators[up] {
		chain = append(chain, up)
	}
	return chain
}

// going is who leaves a space in one step of an op: the threads whose own tabs close there
// (closing, the thread put away first) and a thread whose own tab takes the place of one of
// them (opening, under Panes and Single and for a preview), which counts as open.
type going struct {
	closing []string
	opening string
	keep    string // a tab that stays open whatever closes (close_other_tabs)
}

// closesWith is the thread among g.closing whose remembered set linked tab tb joins as those
// threads' tabs close in space sp: the nearest of its owners that is closing, when no owner of
// tb stays open in sp (its own tab open there and not closing, or g.opening). "" when tb stays:
// it is not linked, no owner of it is closing, or an owner stays open.
func (t *tx) closesWith(sp *Space, tb *Tab, g going) string {
	if !tb.IsLinked() || tb.Stays || tb.ID == g.keep {
		return "" // a tab with "Closes with thread" off stays where it is
	}
	with := ""
	for _, o := range t.owners(tb.Thread) {
		switch {
		case slices.Contains(g.closing, o):
			if with == "" {
				with = o
			}
		case o == g.opening:
			return ""
		default:
			if id := threadTabID(t.st, o); id != "" {
				if osp, _, _ := t.st.FindTab(id); osp == sp {
					return ""
				}
			}
		}
	}
	return with
}

// ownerOpen reports whether an owner of a linked tab of thread has its own tab open in sp.
func (t *tx) ownerOpen(sp *Space, thread string) bool {
	for _, o := range t.owners(thread) {
		if osp, _, _ := t.st.FindTab(threadTabID(t.st, o)); osp != nil && osp == sp {
			return true
		}
	}
	return false
}

// alone is a step in which only thread's tab closes.
func alone(thread string) going { return going{closing: []string{thread}} }
