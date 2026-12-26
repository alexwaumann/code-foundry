package layout

import (
	"cmp"
	"fmt"
	"math"
	"slices"
)

// Placement. A surface opened by a key, a menu or the palette lands:
//
//  1. where it is already open in this space (focused, no second copy);
//
// then, with smart placement on (Options.NoSmartPlacement unset; kindHost), a surface other
// than a composer:
//
//     "kind": in a pane holding a tab of its kind for this thread, after the last of them;
//     "kind-any": in a pane holding a tab of its kind for any thread or none (not a terminal),
//     at the end of its strip;
//
// and otherwise, for a tab whose thread's tab is open in the space:
//
//  2. in a pane holding this thread's linked tabs, after the last of them;
//  3. in a pane next to the thread's pane holding linked surfaces of any thread;
//  4. in any pane of the space holding linked surfaces;
//  5. in a new pane to the right of the thread's pane, at the kind's default size, when the
//     result fits the pane area (fit.go: every open pane keeps its minimum);
//  6. in the thread's own pane, right after the thread's tab.
//
// In 2 to 4 a pane that holds a linked tab of this thread ranks first, then (rule 3) the side
// in the order right, left, below, above, then the nearest by centre distance; a pane of
// terminals the tab would not fit in (canTake) is no candidate. The kind rules rank the same
// way, from the thread's pane (from the focused pane for a tab of no thread or of a thread whose
// tab is not in the space), and skip a collapsed pane. A joined pane is never resized. The
// caller's pane ("+") wins over all of them, and is refused when it cannot take the tab; a tab
// whose thread has no tab in the space, and a tab of no thread, go to the focused pane, or the
// most recently focused pane that can take it (hostPane), when no kind rule placed them. A
// composer tab goes where a thread's own tab goes (threadHost: smart placement).

// The pane area placement measures when the op names none, and the width the rest keeps
// when a new pane's size is raised to its kind's floor: a pane's minimum.
const (
	DefaultW = 1180.0
	DefaultH = 820.0
	KeepPx   = PaneMinW
)

func init() {
	register("open_surface", func() Op { return &OpenSurface{} })
}

// viewport is (w, h), or the default pane area when either is not a positive number.
func viewport(w, h float64) (float64, float64) {
	if !(w > 0) || !(h > 0) || math.IsInf(w, 0) || math.IsInf(h, 0) {
		return DefaultW, DefaultH
	}
	return w, h
}

// OpenSurface opens a surface other than a thread's own tab (that is open_thread) by the
// placement rules. Space is where it opens: by default its thread's space for a linked tab,
// the current space otherwise. Pane is the pane whose "+" asked: the tab opens there, except
// that a linked tab already open is focused where it is (an unlinked one already open in the
// space moves there). W and H are the pane area in layout px (default DefaultW x DefaultH).
// Behind is a tab the user is working in (typing in its editor): when the tab lands in the
// pane showing it, it waits behind it there, as in the focused pane; anywhere else it shows as
// usual. Focus overrides it.
//
// User says the user asked (a window, or the CLI outside a thread): a linked tab it opens new
// while no owner of it has its own tab open in the space starts with "Closes with thread" off
// (Tab.Stays). Every other new linked tab starts on.
//
// By is the thread that asked, for a call from inside one that does not take the focus: a linked
// tab then opens once its thread, or that one, is on screen (opened.go). The daemon's commands
// set it; it is not in the proto.
//
// Own is the tab of the page that asks, which the window shows it in: when it has Tab's
// identity it is the open one, in whatever space it is, so that a page that opens what it shows
// stays where it is. Daemon-only, as the window names the tab.
//
// Merge says that Tab has only the params that were asked for, "" for one to take away. An open
// tab of its identity keeps the others, and its title (mergeTab).
//
// Index and Edge say where it goes when the caller says it, as move_tab takes them: Index its
// place in Pane's strip, Edge a new pane on that side of Pane, or of the whole pane area without
// one, which takes Frac of the room. The tab is placed, and then moved there, in one change; an
// open tab moves too. It is then placed now, also from inside a thread whose tab is not shown.
type OpenSurface struct {
	// ResumeCompanion is a daemon-only selector. Resolve an existing task
	// instead of passing a snapshot of a possibly moved or reset terminal.
	ResumeCompanion string `json:"-"`
	Own             string `json:"-"`

	Space  string  `json:"space,omitempty"`
	Pane   string  `json:"pane,omitempty"`
	Tab    *Tab    `json:"tab"`
	Focus  bool    `json:"focus,omitempty"`
	Behind string  `json:"behind,omitempty"`
	User   bool    `json:"user,omitempty"`
	By     string  `json:"by,omitempty"`
	Merge  bool    `json:"merge,omitempty"`
	Index  *int    `json:"index,omitempty"`
	Edge   Edge    `json:"edge,omitempty"`
	Frac   float64 `json:"frac,omitempty"`
	W      float64 `json:"w,omitempty"`
	H      float64 `json:"h,omitempty"`
}

// OpName implements Op.
func (*OpenSurface) OpName() string { return "open_surface" }

func (o *OpenSurface) apply(t *tx) (Result, error) {
	if o.ResumeCompanion != "" {
		return t.resumeCompanion(o.ResumeCompanion, o.W, o.H)
	}
	if o.Tab == nil {
		return Result{}, fmt.Errorf("no tab given: %w", ErrInvalidArgument)
	}
	tb := o.Tab.Clone()
	if tb.Kind == "thread" {
		return Result{}, fmt.Errorf("a thread's own tab opens with open_thread: %w", ErrInvalidArgument)
	}
	var sp *Space
	var pane *Node
	var err error
	switch {
	case o.Pane == "" && o.Space == "" && t.ownHas(o.Own, tb):
		sp, _, _ = t.st.FindTab(o.Own)
	case o.Pane != "":
		if sp, pane, err = t.pane(o.Pane); err != nil {
			return Result{}, err
		}
		if o.Space != "" && sp.ID != o.Space {
			return Result{}, fmt.Errorf("pane %s is not in space %s: %w", o.Pane, o.Space, ErrInvalidArgument)
		}
	case o.Space != "":
		if sp, err = t.space(o.Space); err != nil {
			return Result{}, err
		}
	case tb.IsLinked():
		if sp, err = t.space(t.st.SpaceOf(tb.Thread)); err != nil {
			return Result{}, err
		}
	default:
		if sp, err = t.space(""); err != nil {
			return Result{}, err
		}
	}
	placed := o.Index != nil || o.Edge != ""
	if placed && (o.Index != nil && o.Pane == "" || o.Index != nil && o.Edge != "") {
		return Result{}, fmt.Errorf("index goes with a pane and no edge: %w", ErrInvalidArgument)
	}
	if !placed && o.By != "" && !o.Focus && tb.IsLinked() && tb.Kind != "compose" && t.ownerOnScreen(tb.Thread) == "" && t.ownerOnScreen(o.By) == "" {
		return t.openLater(sp, tb, o.Merge, o.Pane, o.By)
	}
	if o.Merge {
		k, key, err := Identify(tb)
		if err != nil {
			return Result{}, err
		}
		mergeTab(t.sameTab(sp, k, key, ""), tb)
	}
	w, h := viewport(o.W, o.H)
	var keep *Node
	if _, bp, _ := t.st.FindTab(o.Behind); o.Behind != "" && !o.Focus && bp != nil && bp.Active == o.Behind {
		keep = bp
	}
	// The starting value of "Closes with thread" (decided before the tab is placed: placing it
	// does not open an owner). A tab that is already open keeps its own (placeExisting).
	tb.Stays = o.User && tb.IsLinked() && !t.ownerOpen(sp, tb.Thread)
	res, err := t.placeBy(sp, pane, tb, o.Focus, w, h, tb.Thread, o.Edge, o.Frac)
	// Under Panes and Single a new composer was seated where its place says, as a thread is
	// (placeComposer); any other tab, and a composer that was open already, moves there.
	if seated := t.opts.Mode.Panes() && tb.Kind == "compose" && !res.Existing; err == nil && placed && !seated {
		res, err = t.moveOpened(res, o)
	}
	if err == nil && keep != nil && res.Pane == keep.ID && keep.TabIndex(o.Behind) >= 0 {
		keep.Active = o.Behind
	}
	return res, err
}

// moveOpened moves the tab that o just placed (res) where o's Index and Edge say, as move_tab
// does, and leaves the user's focus where it was unless o takes it.
func (t *tx) moveOpened(res Result, o *OpenSurface) (Result, error) {
	sp, err := t.space(res.Space)
	if err != nil {
		return Result{}, err
	}
	focused, mru := sp.Focus, slices.Clone(sp.MRU)
	var active string
	if fp := paneByID(sp, focused); fp != nil {
		active = fp.Active
	}
	mv := &MoveTab{Tab: res.Tab, Pane: o.Pane, Index: o.Index, Edge: o.Edge, Frac: o.Frac, W: o.W, H: o.H}
	moved, err := mv.apply(t)
	if err != nil {
		return Result{}, err
	}
	res.Space, res.Pane, res.Rule = moved.Space, moved.Pane, "pane"
	to, err := t.space(moved.Space)
	if err != nil {
		return Result{}, err
	}
	pane := paneByID(to, moved.Pane)
	if o.Focus || pane == nil {
		return res, nil
	}
	// move_tab focuses what it moves: give the focus back, and show the tab as a placed one.
	if fp := paneByID(sp, focused); fp != nil {
		sp.Focus, sp.MRU = focused, mru
		if fp.TabIndex(active) >= 0 {
			fp.Active = active
		}
	}
	t.show(to, pane, res.Tab, false)
	return res, nil
}

// ownHas reports whether the open tab own has tb's identity.
func (t *tx) ownHas(own string, tb *Tab) bool {
	if own == "" {
		return false
	}
	_, _, open := t.st.FindTab(own)
	if open == nil || open.Kind != tb.Kind {
		return false
	}
	_, key, err := Identify(tb)
	return err == nil && key == open.Key
}

// Kind is the kind of the tab that it opens, "" for none.
func (o *OpenSurface) Kind() string {
	if o.Tab == nil {
		return ""
	}
	return o.Tab.Kind
}

// place opens tab tb in space sp by the rules above; chosen is the caller's pane or nil.
//
// Under Panes and Single (modes.go) a composer goes where a thread opens (placeComposer), and
// no other tab joins a pane that holds a thread: such a chosen pane is passed over (the rules
// place the tab), the rules skip those panes (admits), and where a rule would put it in one
// (the focused pane, rule 6) it goes to the most recently focused pane of other tabs, else to a
// new pane on that pane's right (surfacePane).
func (t *tx) place(sp *Space, chosen *Node, tb *Tab, focus bool, w, h float64) (Result, error) {
	return t.placeBy(sp, chosen, tb, focus, w, h, tb.Thread, "", 0)
}

// placeBy is place with the rules measured from the pane of thread anchor's tab instead of tb's
// thread's (rules 3 to 6 and the kind rules' ranking): a descendant's tab coming back with the
// lead it was put away with, while its own thread's tab is not open (restore). edge is the side
// of chosen (or of the whole area) that a new composer goes on under Panes and Single, as a
// thread's tab does, in a new pane taking share of the room (placeComposer); the other rules
// leave both to the caller (OpenSurface).
func (t *tx) placeBy(sp *Space, chosen *Node, tb *Tab, focus bool, w, h float64, anchor string, edge Edge, share float64) (Result, error) {
	panes := t.opts.Mode.Panes()
	if panes && chosen != nil && tb.Kind != "compose" && holdsThread(chosen) {
		chosen = nil
	}
	same, err := t.prepare(sp, tb)
	if err != nil {
		return Result{}, err
	}
	if tb.IsLinked() {
		t.dropRemembered(tb.Thread, tb.Key)
		t.keepThread(tb.Thread) // one of its thread's surfaces opened (preview.go)
	}
	if same != nil {
		if panes && same.Kind == "compose" {
			chosen = nil // a composer is focused where it is: it never joins another pane
		}
		carryOver(same, tb)
		return t.placeExisting(sp, chosen, same, tb, focus), nil
	}
	if panes && tb.Kind == "compose" {
		return t.placeComposer(sp, chosen, tb, focus, edge, share, w, h)
	}
	put := func(p *Node, at int, rule string) (Result, error) {
		if panes && holdsThread(p) {
			np, fold, err := t.surfacePane(sp, p, tb, w, h)
			if err != nil {
				return Result{}, err
			}
			t.show(sp, np, tb.ID, focus)
			if fold {
				t.refold(np.ID)
			}
			return Result{Space: sp.ID, Pane: np.ID, Tab: tb.ID, Rule: rule, Collapsed: fold}, nil
		}
		p.Tabs = slices.Insert(p.Tabs, clampIndex(at, len(p.Tabs)), tb)
		t.show(sp, p, tb.ID, focus)
		return Result{Space: sp.ID, Pane: p.ID, Tab: tb.ID, Rule: rule}, nil
	}
	if chosen != nil {
		if !canTake(sp, chosen, w, h, tb) {
			return Result{}, ErrNoRoom
		}
		return put(chosen, chosen.TabIndex(chosen.Active)+1, "pane")
	}
	// As in the GUI, prefer the pane showing the PR over a different
	// PR's diff. An explicitly chosen pane or an existing tab won above.
	if tb.Kind == "prdiff" {
		key, _ := prKey("pr:")(tb) // prepare already validated the same slug and number.
		if pr := t.sameTab(sp, kinds["pullrequest"], key, ""); pr != nil {
			_, p, _ := t.st.FindTab(pr.ID)
			if !p.Collapsed && canTake(sp, p, w, h, tb) && t.admits(p, tb) {
				return put(p, p.TabIndex(p.Active)+1, "pr")
			}
		}
	}
	tsp, tp, _ := t.st.FindTab(threadTabID(t.st, anchor))
	if !tb.IsLinked() || tp == nil || tsp != sp {
		tp = nil // the thread's pane is not in this space: the kind rules rank from the focused pane
	}
	if p, at, rule := t.kindHost(sp, tp, tb, w, h); p != nil {
		return put(p, at, rule)
	}
	if tp == nil {
		fp, rule := hostPane(sp, w, h, tb), "focused"
		if tb.Kind == "compose" {
			// A composer is a thread to be: it opens where a thread's own tab opens.
			var near bool
			if fp, near = t.threadHost(sp, w, h, tb); near {
				rule = "near"
			}
		}
		if fp == nil {
			fp = &Node{T: NodePane, ID: t.newID("p-"), Tabs: []*Tab{tb}, Active: tb.ID}
			sp.Root = fp
			t.show(sp, fp, tb.ID, focus)
			return Result{Space: sp.ID, Pane: fp.ID, Tab: tb.ID, Rule: "focused"}, nil
		}
		return put(fp, fp.TabIndex(fp.Active)+1, rule)
	}
	L := Rects(sp.Root, w, h)

	// Rule 2: a pane holding this thread's linked tabs, after the last of them.
	var mine []*Node
	for _, p := range Panes(sp.Root) {
		if lastLinkedOf(p, tb.Thread) >= 0 && canTake(sp, p, w, h, tb) && t.admits(p, tb) {
			mine = append(mine, p)
		}
	}
	if len(mine) > 0 {
		p := rank(L, tp, tb.Thread, mine, false)[0]
		return put(p, lastLinkedOf(p, tb.Thread)+1, "2")
	}

	// Rule 3: a pane next to the thread's pane holding linked surfaces.
	var next []*Node
	for _, side := range sideOrder {
		for _, id := range L.SideNeighbours(tp.ID, side) {
			if _, p := t.st.FindPane(id); p != nil && holdsLinked(p) && !slices.Contains(next, p) && canTake(sp, p, w, h, tb) && t.admits(p, tb) {
				next = append(next, p)
			}
		}
	}
	if len(next) > 0 {
		p := rank(L, tp, tb.Thread, next, true)[0]
		return put(p, len(p.Tabs), "3")
	}

	// Rule 4: any pane of the space holding linked surfaces.
	var holding []*Node
	for _, p := range Panes(sp.Root) {
		if holdsLinked(p) && canTake(sp, p, w, h, tb) && t.admits(p, tb) {
			holding = append(holding, p)
		}
	}
	if len(holding) > 0 {
		p := rank(L, tp, tb.Thread, holding, false)[0]
		return put(p, len(p.Tabs), "4")
	}

	// Rule 5: room for a new pane to the right of the thread's pane.
	if frac, ok := roomBeside(L.Rects[tp.ID].W, tb.Kind); ok && fitsBeside(sp, tp.ID, Right, w, h, tb) {
		np := &Node{T: NodePane, ID: t.newID("p-"), Tabs: []*Tab{tb}, Active: tb.ID}
		if err := insertBeside(sp, tp.ID, Right, np, frac, t.newID("s-")); err != nil {
			return Result{}, err
		}
		t.show(sp, np, tb.ID, focus)
		return Result{Space: sp.ID, Pane: np.ID, Tab: tb.ID, Rule: "5"}, nil
	}

	// Rule 6: the thread's own pane, right after the thread's tab.
	return put(tp, tp.TabIndex(threadTabID(t.st, anchor))+1, "6")
}

// placeExisting is rule 1: the identity is already open. The caller's pane takes an unlinked
// tab open elsewhere in its space; otherwise the tab is focused where it is. Params and title
// given with the request replace the open tab's, as add_tab does.
func (t *tx) placeExisting(sp *Space, chosen *Node, same, req *Tab, focus bool) Result {
	takeRequest(same, req)
	ssp, sp2, _ := t.st.FindTab(same.ID)
	if chosen != nil && !same.IsLinked() && ssp == sp && sp2 != chosen {
		detach(sp, sp2, same.ID)
		chosen.Tabs = slices.Insert(chosen.Tabs, chosen.TabIndex(chosen.Active)+1, same)
		sp2 = chosen
	}
	t.show(ssp, sp2, same.ID, focus)
	return Result{Space: ssp.ID, Pane: sp2.ID, Tab: same.ID, Existing: true, ExistingThread: same.Thread, Rule: "1"}
}

// carryOver gives req what the open tab same of its identity is in the middle of and req does
// not name.
func carryOver(same, req *Tab) {
	// Opening Diff without a particular file resumes the current one.
	// An explicit file (including a conversation link) still takes precedence.
	if req.Kind == "prdiff" && req.Params["path"] == "" && same.Params["path"] != "" {
		req.Params["path"] = same.Params["path"]
	}
	keepSeq(same, req)
	reopenFile(same, req)
	keepGalleryOpen(same, req)
}

// takeRequest gives the open tab same the params and the title of a request to open it again.
func takeRequest(same, req *Tab) {
	if req.Params != nil {
		same.Params = req.Params
	}
	if req.Title != "" {
		same.Title = req.Title
	}
}

// kindHost is where smart placement puts tb by its kind, and the index it goes at, or nil when
// no rule applies: a pane holding a tab of tb's kind for tb's thread, after the last of them
// (rule "kind"); else, for any kind but a terminal, a pane holding a tab of tb's kind for any
// thread or none, at the end of its strip ("kind-any"). Kind is the exact kind string.
// Candidates are open (not collapsed) panes that can take tb (canTake), ranked by rank from tp,
// the thread's pane, or from the focused pane when tp is nil. Off with Options.NoSmartPlacement,
// and for a composer (threadHost places it).
func (t *tx) kindHost(sp *Space, tp *Node, tb *Tab, w, h float64) (*Node, int, string) {
	if t.opts.NoSmartPlacement || tb.Kind == "compose" {
		return nil, 0, ""
	}
	from := tp
	if from == nil {
		from = focusedPane(sp)
	}
	if from == nil {
		return nil, 0, ""
	}
	holding := func(match func(*Tab) bool) []*Node {
		var out []*Node
		for _, p := range Panes(sp.Root) {
			if !p.Collapsed && slices.ContainsFunc(p.Tabs, match) && canTake(sp, p, w, h, tb) && t.admits(p, tb) {
				out = append(out, p)
			}
		}
		return out
	}
	L := Rects(sp.Root, w, h)
	if tb.IsLinked() {
		mine := func(x *Tab) bool { return x.Kind == tb.Kind && x.IsLinked() && x.Thread == tb.Thread }
		if c := holding(mine); len(c) > 0 {
			p := rank(L, from, tb.Thread, c, false)[0]
			return p, lastIndexFunc(p.Tabs, mine) + 1, "kind"
		}
	}
	if tb.Kind == "terminal" {
		return nil, 0, "" // terminals keep their own room rules (canTake), not another thread's terminals
	}
	if c := holding(func(x *Tab) bool { return x.Kind == tb.Kind }); len(c) > 0 {
		p := rank(L, from, tb.Thread, c, false)[0]
		return p, len(p.Tabs), "kind-any"
	}
	return nil, 0, ""
}

// lastIndexFunc is the index of the last tab of tabs that match, or -1.
func lastIndexFunc(tabs []*Tab, match func(*Tab) bool) int {
	for i := len(tabs) - 1; i >= 0; i-- {
		if match(tabs[i]) {
			return i
		}
	}
	return -1
}

// sideOrder is the order rule 3 tries the thread pane's sides in.
var sideOrder = []Edge{Right, Left, Bottom, Top}

// rank orders candidate panes for rules 2 to 4 and the kind rules: a pane holding a linked tab of thread first;
// then, with bySide, the side of the thread's pane it touches in sideOrder; then the nearest
// by the distance between centres (|dx| + |dy|); then layout order.
func rank(L *Layout, tp *Node, thread string, cands []*Node, bySide bool) []*Node {
	r := L.Rects[tp.ID]
	cx, cy := r.X+r.W/2, r.Y+r.H/2
	side := func(p *Node) int {
		if !bySide {
			return 0
		}
		for i, s := range sideOrder {
			if slices.Contains(L.SideNeighbours(tp.ID, s), p.ID) {
				return i
			}
		}
		return len(sideOrder)
	}
	dist := func(p *Node) float64 {
		o := L.Rects[p.ID]
		return math.Abs(o.X+o.W/2-cx) + math.Abs(o.Y+o.H/2-cy)
	}
	mineFirst := func(p *Node) int {
		if lastLinkedOf(p, thread) >= 0 {
			return 0
		}
		return 1
	}
	out := slices.Clone(cands) // cands are in layout order; the sort is stable
	slices.SortStableFunc(out, func(a, b *Node) int {
		return cmp.Or(
			cmp.Compare(mineFirst(a), mineFirst(b)),
			cmp.Compare(side(a), side(b)),
			cmp.Compare(dist(a), dist(b)),
		)
	})
	return out
}

// roomBeside is the share of a pane width wide that a new pane of kind to its right takes
// (rule 5): the kind's default share, raised to its floor when the rest still keeps KeepPx.
// Whether there is room is not its question: the tree after the split must fit (fitsBeside).
func roomBeside(width float64, kind string) (float64, bool) {
	k, ok := KindOf(kind)
	if !ok {
		return 0, false
	}
	room := width - Gutter
	if room <= 0 {
		return 0, false
	}
	return k.sizeIn(room) / room, true
}

// sizeIn is the px a new pane of kind k takes of room px: its default share, raised to its
// floor when the rest still keeps KeepPx.
func (k *Kind) sizeIn(room float64) float64 {
	px := k.DefaultFrac * room
	if k.FloorPx > 0 && px < k.FloorPx && room-k.FloorPx >= KeepPx {
		px = k.FloorPx
	}
	return px
}

// lastLinkedOf is the index of the last linked tab of thread in pane p, or -1.
func lastLinkedOf(p *Node, thread string) int {
	for i := len(p.Tabs) - 1; i >= 0; i-- {
		if tb := p.Tabs[i]; tb.IsLinked() && tb.Thread == thread {
			return i
		}
	}
	return -1
}

// holdsLinked reports whether pane p holds a linked surface of any thread.
func holdsLinked(p *Node) bool {
	return slices.ContainsFunc(p.Tabs, (*Tab).IsLinked)
}

// hostPane is the pane a tab goes to when it goes to the focused pane: the focused pane when it
// can take tb (canTake), else the most recently focused pane that can, else the focused pane
// all the same (no pane can: automatic folding copes, as for a small window). Nil in an empty
// space.
func hostPane(sp *Space, w, h float64, tb *Tab) *Node {
	fp := focusedPane(sp)
	if fp == nil || canTake(sp, fp, w, h, tb) {
		return fp
	}
	if p := recentTaker(sp, w, h, tb); p != nil {
		return p
	}
	return fp
}

// threadHost is the pane a thread's own tab, or a composer tab, opens in when nothing chose a
// pane. With smart placement on (Options.NoSmartPlacement unset): the focused pane when it
// holds a thread (holdsThread) and can take tb; else the open pane holding a thread nearest
// the focused pane that can (rank: distance between centres, then layout order); else, with
// no such pane, hostPane. Near says it went to a pane other than the focused one by that
// rule. Nil in an empty space.
func (t *tx) threadHost(sp *Space, w, h float64, tb *Tab) (p *Node, near bool) {
	fp := focusedPane(sp)
	if t.opts.NoSmartPlacement || fp == nil {
		return hostPane(sp, w, h, tb), false
	}
	if holdsThread(fp) && canTake(sp, fp, w, h, tb) {
		return fp, false
	}
	var cands []*Node
	for _, p := range Panes(sp.Root) {
		if p != fp && !p.Collapsed && holdsThread(p) && canTake(sp, p, w, h, tb) {
			cands = append(cands, p)
		}
	}
	if len(cands) == 0 {
		return hostPane(sp, w, h, tb), false
	}
	return rank(Rects(sp.Root, w, h), fp, "", cands, false)[0], true
}

// holdsThread reports whether pane p holds a thread: a thread's own tab or a composer tab,
// active or not.
func holdsThread(p *Node) bool {
	return slices.ContainsFunc(p.Tabs, func(tb *Tab) bool { return tb.Kind == "thread" || tb.Kind == "compose" })
}

// recentTaker is the most recently focused open pane of sp that can take tb (by the space's
// MRU, then layout order for panes never focused), or nil.
func recentTaker(sp *Space, w, h float64, tb *Tab) *Node {
	panes := Panes(sp.Root)
	order := make([]*Node, 0, len(panes))
	for _, id := range sp.MRU {
		for _, p := range panes {
			if p.TabIndex(id) >= 0 && !slices.Contains(order, p) {
				order = append(order, p)
			}
		}
	}
	for _, p := range panes {
		if !slices.Contains(order, p) {
			order = append(order, p)
		}
	}
	for _, p := range order {
		if !p.Collapsed && canTake(sp, p, w, h, tb) {
			return p
		}
	}
	return nil
}

// focusedPane is the space's focused pane, or nil when it has none.
func focusedPane(sp *Space) *Node {
	for _, p := range Panes(sp.Root) {
		if p.ID == sp.Focus {
			return p
		}
	}
	return nil
}

// threadTabID is the id of thread's own tab, or "" when it is not open (or thread is "").
func threadTabID(st *State, thread string) string {
	if thread == "" {
		return ""
	}
	key := "thread:" + thread
	for _, sp := range st.Spaces {
		for _, p := range Panes(sp.Root) {
			for _, tb := range p.Tabs {
				if tb.Key == key {
					return tb.ID
				}
			}
		}
	}
	return ""
}
