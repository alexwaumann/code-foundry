package layout

import (
	"fmt"
	"slices"
)

func init() {
	register("close_other_tabs", func() Op { return &CloseOtherTabs{} })
}

// CloseOtherTabs closes every tab of a tab's pane but that tab (docs/notes/tab-close-others.md).
// Each thread tab among them closes as close_thread closes it, first: the thread's linked tabs
// in its space are remembered (Result.Kept), wherever they are, except the tab kept, which
// stays open. The other tabs close (Result.Closed). The tab kept becomes its pane's active tab,
// and takes the focus when the focus was in its pane; a focus elsewhere stays. A pane with no
// other tab changes nothing.
//
// Record puts the closed tabs in their space's reopen history as one entry (reopen.go), so one
// reopen brings them all back into the pane in their old order. W and H are the pane area that
// measures where remembered tabs were (default DefaultW x DefaultH).
type CloseOtherTabs struct {
	Tab    string  `json:"tab"`
	W      float64 `json:"w,omitempty"`
	H      float64 `json:"h,omitempty"`
	Record bool    `json:"record,omitempty"`
}

// OpName implements Op.
func (*CloseOtherTabs) OpName() string { return "close_other_tabs" }

func (o *CloseOtherTabs) setArea(w, h float64) { area(&o.W, &o.H, w, h) }

func (o *CloseOtherTabs) apply(t *tx) (Result, error) {
	sp, pane, keep, err := t.tab(o.Tab)
	if err != nil {
		return Result{}, err
	}
	res := Result{Space: sp.ID, Pane: pane.ID, Tab: keep.ID}
	if len(pane.Tabs) <= 1 {
		return res, nil
	}
	w, h := viewport(o.W, o.H)
	here := sp.Focus == pane.ID
	active := pane.Active
	g := going{keep: keep.ID} // every other thread of the pane closes in this one step
	var threads []*Tab
	for _, tb := range pane.Tabs {
		if tb.ID != keep.ID && tb.Kind == "thread" {
			threads = append(threads, tb)
			g.closing = append(g.closing, tb.Thread)
		}
	}
	for _, tb := range threads {
		res.Kept = append(res.Kept, t.putAway(sp, tb.Thread, pane.ID, w, h, g)...)
	}
	// What is left besides the tab kept closes, threads among it: the pane as it is now is
	// what the reopen history keeps.
	var closing []*Tab
	for _, tb := range pane.Tabs {
		if tb.ID != keep.ID {
			closing = append(closing, tb)
		}
	}
	if o.Record {
		recordOthers(sp, pane, keep, closing, active)
	}
	ids := make([]string, len(closing))
	for i, tb := range closing {
		ids[i] = tb.ID
	}
	pane.Tabs = []*Tab{keep}
	pane.Active = keep.ID
	forget(sp, ids...)
	if here {
		focusTab(sp, pane, keep.ID)
	}
	res.Closed = closing
	return res, nil
}

// recordOthers records tabs, about to close around tab keep in pane p: one tab as close_tab
// records it, several as one entry whose Index is keep's place among the recorded tabs (those
// before it went before it) and whose Active is the pane's active tab when the close began.
func recordOthers(sp *Space, p *Node, keep *Tab, tabs []*Tab, active string) {
	if len(tabs) == 1 {
		recordTab(sp, p, tabs[0])
		return
	}
	at := 0
	for _, tb := range p.Tabs {
		if tb.ID == keep.ID {
			break
		}
		if recordable(tb) {
			at++
		}
	}
	if !slices.ContainsFunc(tabs, func(tb *Tab) bool { return tb.ID == active }) {
		active = ""
	}
	record(sp, &Closed{Pane: p.ID, Tabs: slices.Clone(tabs), Index: at, Active: active})
}

// places is where each of tabs (a several-tab entry's tabs that can come back, with the ids
// they had) goes back into the entry's pane: its index there, counting the tab that stayed at
// e.Index. show is the index in tabs of the entry's active tab, else 0.
func (e *Closed) places(tabs []*Tab) (at []int, show int) {
	at = make([]int, len(tabs))
	for i, tb := range tabs {
		o := slices.IndexFunc(e.Tabs, func(et *Tab) bool { return et.ID == tb.ID })
		if o < 0 {
			o = i
		}
		if o >= e.Index {
			o++ // after the tab that stayed
		}
		at[i] = o
		if tb.ID != "" && tb.ID == e.Active {
			show = i
		}
	}
	return at, show
}

// reopenTabs puts the tabs of a several-tab entry (close_other_tabs) back: each into the
// entry's pane at its place in at (places), or as reopenTab places one when the pane is gone
// or cannot take it. tabs[show] takes the focus.
func (t *tx) reopenTabs(sp *Space, e *Closed, tabs []*Tab, at []int, show int, w, h float64) (Result, error) {
	var out Result
	focus := ""
	for i, tb := range tabs {
		res, err := t.reopenTab(sp, &Closed{Pane: e.Pane, Tabs: e.Tabs, Index: at[i]}, tb, w, h)
		if err != nil {
			return Result{}, err
		}
		out.Back = append(out.Back, res.Back...)
		out.Placed = append(out.Placed, res.Placed...)
		out.Fresh = append(out.Fresh, res.Fresh...)
		out.Collapsed = out.Collapsed || res.Collapsed
		if out.FreshQuick == "" {
			out.FreshQuick = res.FreshQuick
		}
		if i == show {
			focus = res.Tab
		}
	}
	osp, p, _ := t.st.FindTab(focus)
	if p == nil {
		return Result{}, fmt.Errorf("reopened tab %s went missing: %w", focus, ErrBroken)
	}
	t.show(osp, p, focus, true)
	out.Space, out.Pane, out.Tab = osp.ID, p.ID, focus
	return out, nil
}
