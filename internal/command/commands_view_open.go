package command

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"path/filepath"

	"connectrpc.com/connect"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
)

// file.open, diff.open, mcp.open: a thread's surfaces as tabs of the shell window's layout.
//
// Each verb checks its item as it always has, then opens a tab linked to the thread through the
// layout's open_surface, placed by the rules (or focused where it is, when a tab of the same
// identity is open). The tab is the whole effect: no intent goes to the windows.
//
// Focus follows the layout verbs' rule: the user's call (the app, the CLI outside a thread)
// focuses the tab; a thread's never does without --focus.

// Tab kinds of the item verbs (internal/layout/identity.go).
const (
	tabFile    = "file"
	tabDiff    = "diff"
	tabPR      = "pullrequest"
	tabPRDiff  = "prdiff"
	tabGallery = "gallery"
	tabMcp     = "mcp"
	tabPRs     = "prs"
	tabProjs   = "projects"
	tabUsage   = "usage"
)

// tabs opens surfaces as tabs of the layout.
type tabs struct{ store layoutstore.Store }

// open opens tb by the placement rules, or where a says: in --pane (a pane's "+" menu), and for a
// verb with placeArgs at --index there, or in a new pane --beside or on an --outer edge. It
// takes the user's focus when focus. Uctx says who asked: the user (the starting value of a
// linked tab's "Closes with thread", core.OpenSurface.User) or a thread, whose tab shows once it
// is on screen (core.OpenSurface.By).
func (o tabs) open(ctx context.Context, uctx Context, tb *core.Tab, a Args, focus bool) (layoutstore.Commit, error) {
	if o.store == nil {
		return layoutstore.Commit{}, errNoLayout
	}
	l := layout{store: o.store}
	p, err := l.place(o.store.Snapshot().State, a, "")
	if err != nil {
		return layoutstore.Commit{}, err
	}
	c, err := l.apply(ctx, &core.OpenSurface{Tab: tb, Pane: p.Pane, Index: p.Index, Edge: p.Edge, Frac: p.Size, Focus: focus, User: uctx.FromUser(), By: uctx.AskingThread(), Own: uctx.ViewTab}, !focus)
	if err != nil {
		return layoutstore.Commit{}, fmt.Errorf("could not open its tab: %w", err)
	}
	return c, nil
}

// where says, for the result of an item verb that opened tab id for thread, what the layout
// now holds that its message must not get wrong: the thread of an open tab it used (another
// thread's, or none: a file is one per path), and, when thread's own tab is open in no space,
// where its tab went instead of beside it. A closed thread's surface goes to its space's
// focused pane (or, by smart placement, a pane holding tabs of its kind), behind the tab
// shown there when the call keeps the user's focus.
func (o tabs) where(r *PanelResult, thread string) {
	st := o.store.Snapshot().State
	sp, p, tb := st.FindTab(r.Tab)
	if tb == nil {
		if tb = st.OpenedTab(r.Tab); tb != nil {
			r.TabThread = tb.Thread
		}
		return
	}
	r.TabThread = tb.Thread
	if threadTabOpen(st, thread) || r.Existing {
		return
	}
	r.ThreadNotOpen = true
	r.Behind = p.Active != tb.ID
	r.OtherSpace = sp.ID != st.CurrentSpace
}

// threadTabOpen reports whether thread's own tab is open in any space.
func threadTabOpen(st *core.State, thread string) bool {
	for _, sp := range st.Spaces {
		if holdsTab(sp, func(tb *core.Tab) bool { return tb.Kind == "thread" && tb.Thread == thread }) {
			return true
		}
	}
	return false
}

func holdsTab(sp *core.Space, match func(*core.Tab) bool) bool {
	for _, p := range core.Panes(sp.Root) {
		for _, tb := range p.Tabs {
			if match(tb) {
				return true
			}
		}
	}
	return false
}

// openLead is how the item verbs' descriptions say where the tab goes.
const openLead = "beside a thread (from a thread: its own; in the app: the selected one), " +
	"or focus it where it is when the same one is open: "

// openThreadArg is the item verbs' --thread.
var openThreadArg = ArgSpec{
	Name: "thread", Type: String, Context: ContextThread, ID: ThreadID,
	Description: "Thread the tab belongs to; it opens beside it without taking the user's focus " +
		"(default: the thread this runs in, $CODE_FOUNDRY_THREAD; in the app: the selected thread)" + IDHelp,
}

// openFocusArg is the item verbs' --focus.
var openFocusArg = ArgSpec{Name: "focus", Type: Bool,
	Description: "Also take the user's focus to the tab; only when the user asked to be taken there"}

// openPaneArg is the --pane of the verbs that open a tab.
var openPaneArg = paneIDArg("pane", "Open the tab in this pane (the pane's + menu); a linked tab that is already open is focused where it is")

// itemTab is the tab of kind an item verb opens for thread, showing params. Its title is what
// `layout get` names it by until the window retitles it.
func itemTab(kind, thread string, params map[string]string) *core.Tab {
	tb := &core.Tab{Kind: kind, Thread: thread, Params: maps.Clone(params)}
	switch kind {
	case tabFile:
		tb.Title = params["title"]
		if tb.Title == "" && params["path"] != "" {
			tb.Title = filepath.Base(params["path"])
		}
	case tabPR:
		tb.Title = "#" + params["number"]
	case tabPRDiff:
		tb.Title = "Diff #" + params["number"]
	case tabGallery, tabDiff:
		tb.Title = params["title"]
	}
	return tb
}

// showTab runs an item verb for thread id: the thread (an unknown one fails), the item's own
// check (which gives the tab's params or refuses), then the thread's tab of kind in the
// layout. A refusal opens nothing.
func showTab(ctx context.Context, o tabs, t ThreadGetter, e Emitter, uctx Context, a Args, id, kind string, check panelCheck) (Result, error) {
	th, err := itemThread(ctx, t, id)
	if err != nil {
		return Result{}, err
	}
	var params map[string]string
	if check != nil {
		if params, err = check(ctx, th, a); err != nil {
			return Result{}, err
		}
	}
	out, err := openItem(ctx, o, e, uctx, a, id, kind, params)
	if err != nil {
		return Result{}, err
	}
	return out.result(uctx), nil
}

// openItem opens the tab of kind for thread id, or of no thread for "", and says where it is.
func openItem(ctx context.Context, o tabs, e Emitter, uctx Context, a Args, id, kind string, params map[string]string) (PanelResult, error) {
	focus := wantsFocus(uctx, a)
	c, err := o.open(ctx, uctx, itemTab(kind, id, params), a, focus)
	if err != nil {
		return PanelResult{}, err
	}
	out := PanelResult{Windows: windowsOf(e), Thread: id}
	out.placed(c, focus)
	if id != "" {
		o.where(&out, id)
	} else if _, _, tb := o.store.Snapshot().State.FindTab(out.Tab); tb != nil {
		out.TabThread = tb.Thread
	}
	return out, nil
}

// result is r as an item verb's: its text is for who asked outside the app.
func (r PanelResult) result(uctx Context) Result {
	res := Result{JSON: r}
	if uctx.ActiveView == "" {
		res.Message = r.message()
	}
	return res
}

// showItem is showTab with the view verbs' dependencies.
func (d ViewDeps) showItem(ctx context.Context, uctx Context, a Args, id, kind string, check panelCheck) (Result, error) {
	return showTab(ctx, tabs{d.Layout}, d.Thread, d.Emitter, uctx, a, id, kind, check)
}

// placed records where the layout put the verb's tab, and at which revision.
func (r *PanelResult) placed(c layoutstore.Commit, focus bool) {
	r.Tab, r.Pane, r.Space, r.rule, r.Existing, r.TabFocused = c.Result.Tab, c.Result.Pane, c.Result.Space, c.Result.Rule, c.Result.Existing, focus
	r.rev = c.Rev
}

// rulePhrases say how placement chose a tab's pane (core.Result.Rule).
var rulePhrases = map[string]string{
	"2": "beside the thread's other tabs", "3": "in a pane next to the thread's", "4": "in a pane of linked tabs",
	"5": "in a new pane right of the thread", "6": "in the thread's own pane", "pane": "in the pane asked for",
	"focused": "in the focused pane", "near": "in the pane of the nearest thread",
	"kind": "beside the thread's other tabs of its kind", "kind-any": "with the open tabs of its kind",
}

// tabMessage is an item verb's text: where its tab is, and the windows that show the layout.
// A tab already open names the thread it belongs to, which may not be the asker's; a tab for a
// thread whose own tab is not open says where it went instead, so the model does not tell the
// user it is beside the thread.
func (r PanelResult) tabMessage() string {
	msg := fmt.Sprintf("opened tab %s in pane %s for thread %s", r.Tab, r.Pane, r.Thread)
	if r.Thread == "" {
		msg = fmt.Sprintf("opened tab %s (of no thread) in pane %s of space %s", r.Tab, r.Pane, r.Space)
	}
	if p := rulePhrases[r.rule]; p != "" {
		msg += " (" + p + ")"
	}
	switch {
	case r.Pane == "" && r.Existing:
		msg = fmt.Sprintf("thread %s's tab %s is already open (nothing new opened)", r.TabThread, r.Tab)
	case r.Pane == "":
		msg = fmt.Sprintf("opened tab %s beside thread %s", r.Tab, r.Thread)
	case r.Existing && r.TabThread == "":
		msg = fmt.Sprintf("tab %s (of no thread) is already open in pane %s (nothing new opened)", r.Tab, r.Pane)
	case r.Existing:
		msg = fmt.Sprintf("thread %s's tab %s is already open in pane %s (nothing new opened)", r.TabThread, r.Tab, r.Pane)
	case r.ThreadNotOpen:
		where := "the focused pane of its space"
		if r.rule == "kind" || r.rule == "kind-any" {
			where = "with the open tabs of its kind"
		}
		msg = fmt.Sprintf("thread %s's tab is not open, so tab %s opened in pane %s, %s", r.Thread, r.Tab, r.Pane, where)
		if r.OtherSpace {
			msg += " (" + r.Space + ", not the space the user is in)"
		}
		if r.Behind {
			msg += ", behind the tab shown there"
		}
	}
	if r.TabFocused {
		msg += "; it has the user's focus"
	}
	if r.Windows == 0 {
		return msg + "; no app window is open"
	}
	return msg + fmt.Sprintf("; windows=%d", r.Windows)
}

// pageTab opens a page's tab (the Pull Requests, Projects or Usage page, one per space) in the
// current space, or where placeArgs say. params nil keeps what an open tab shows; empty replaces it.
func (d ViewDeps) pageTab(ctx context.Context, uctx Context, a Args, kind string, params map[string]string) (layoutstore.Commit, error) {
	return tabs{d.Layout}.open(ctx, uctx, &core.Tab{Kind: kind, Params: maps.Clone(params)}, a, wantsFocus(uctx, a))
}

// PageTabResult is a page verb's JSON: the app windows connected, and where its tab is.
type PageTabResult struct {
	Windows  int    `json:"windows" doc:"The app windows that are open."`
	Tab      string `json:"tabId"`
	Pane     string `json:"paneId"`
	Space    string `json:"spaceId"`
	Existing bool   `json:"existing,omitempty" doc:"The page's tab was open already."`
	// rev is the layout's revision with the tab where it is, for navigated.
	rev uint64
}

// showPageTab runs a page verb: the refusal from a thread no window shows, then the page's tab
// of kind, which is the whole effect.
func (d ViewDeps) showPageTab(ctx context.Context, uctx Context, a Args, kind string, params map[string]string) (Result, error) {
	if err := d.refusePage(uctx, a); err != nil {
		return Result{}, err
	}
	c, err := d.pageTab(ctx, uctx, a, kind, params)
	if err != nil {
		return Result{}, err
	}
	placed := c.Result
	n := windowsOf(d.Emitter)
	res := Result{JSON: PageTabResult{Windows: n, Tab: placed.Tab, Pane: placed.Pane, Space: placed.Space, Existing: placed.Existing, rev: c.Rev}}
	if uctx.ActiveView != "" {
		return res, nil
	}
	res.Message = fmt.Sprintf("opened %s tab %s in pane %s of space %s", kind, placed.Tab, placed.Pane, placed.Space)
	if placed.Existing {
		res.Message = fmt.Sprintf("%s tab %s is already open in pane %s of space %s", kind, placed.Tab, placed.Pane, placed.Space)
	}
	res.Message += "; " + EmitResult{Windows: n}.windows()
	return res, nil
}

// threadDiffCommand is thread.diff, the key for "the thread's diff, and back": from a
// thread's tab or any surface linked to it, the thread's diff (its checkout's), focused; from
// that diff, the thread's tab. Its chord is cmd+shift+d.
func (d ViewDeps) threadDiffCommand() Command {
	l := layout{store: d.Layout}
	return Command{
		Name:     "thread.diff",
		Internal: ForWindow,
		JSON:     layoutJSON,
		Title:    "Toggle Thread Diff",
		Description: "Go to the focused thread's diff, opening it beside the thread when it is not open; from that diff, go back " +
			"to the thread. Acts on the focused tab (--tab: that one); it only moves the user's focus.",
		Category:    "View",
		Args:        []ArgSpec{tabIDArg("The tab to start from (default: the focused tab)"), focusArg},
		Keybindings: []string{"cmd+shift+d"},
		NoIndex:     true,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if err := onlyFocus(uctx, a, "thread.diff"); err != nil {
				return Result{}, err
			}
			snap, err := l.state()
			if err != nil {
				return Result{}, err
			}
			_, _, tb, err := l.tab(snap.State, uctx, a, "tab")
			if err != nil {
				return Result{}, err
			}
			thread := tb.Thread
			switch {
			case thread == "":
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("tab %s belongs to no thread", tb.ID))
			case tb.Kind == tabDiff:
				c, err := l.apply(ctx, &core.OpenThread{Thread: thread, Focus: true}, false)
				if err != nil {
					return Result{}, err
				}
				return layoutResult(uctx, c, fmt.Sprintf("back to thread %s (tab %s)", thread, c.Result.Tab)), nil
			}
			params, err := d.ownDiff(ctx, thread)
			if err != nil {
				return Result{}, err
			}
			want := itemTab(tabDiff, thread, params)
			var op core.Op = &core.OpenSurface{Tab: want, Focus: true, User: uctx.FromUser()}
			open := openDiff(snap.State, want)
			if open != "" {
				// Focus it as it is: the user's choices in it (a file, the sides) stay.
				op = &core.FocusTab{Tab: open}
			}
			c, err := l.apply(ctx, op, false)
			if err != nil {
				return Result{}, err
			}
			return layoutResult(uctx, c, fmt.Sprintf("thread %s's diff is tab %s", thread, cmp.Or(open, c.Result.Tab))), nil
		},
	}
}

// ownDiff is the params of a thread's own diff: its checkout, everything the branch changed.
func (d ViewDeps) ownDiff(ctx context.Context, thread string) (map[string]string, error) {
	if d.Thread == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, fmt.Errorf("no threads here"))
	}
	t, err := d.Thread.Get(ctx, thread, false)
	if err != nil {
		return nil, err
	}
	if t.GetProjectId() == "" || t.GetWorktreePath() == "" {
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("thread %s runs in no project worktree, so it has no diff", thread))
	}
	return map[string]string{"project": t.GetProjectId(), "worktree": t.GetWorktreePath(), "own": "1"}, nil
}

// openDiff is the open tab with want's identity in its thread's space, "" when there is none.
func openDiff(st *core.State, want *core.Tab) string {
	if tb := openLinked(st, want); tb != nil {
		return tb.ID
	}
	return ""
}

// openLinked is the open tab with want's identity in its thread's space, nil when there is none.
func openLinked(st *core.State, want *core.Tab) *core.Tab {
	_, key, err := core.Identify(want)
	if err != nil || st == nil {
		return nil
	}
	sp := st.Space(st.SpaceOf(want.Thread))
	if sp == nil {
		return nil
	}
	for _, p := range core.Panes(sp.Root) {
		for _, tb := range p.Tabs {
			if tb.Key == key {
				return tb
			}
		}
	}
	return nil
}
