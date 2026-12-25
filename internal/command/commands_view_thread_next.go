package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strconv"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/sidebar"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
)

// ViewNeedsPopup is the ShowView name that opens the Needs you popup of the thread its
// "thread" param names, or with none closes the one open. Its "seq" param is what the window
// reports back once it carried it out (UiService.PublishSidebarOrder popup_seq). Its
// "dismissed" param, from the window's own press, is how many popups the user had closed then:
// a window where the user closed one since opens none (an Escape right after the key).
const ViewNeedsPopup = "needs.popup"

// SidebarOrders is what thread.next chooses by: each window's sidebar order (sidebar.Orders).
type SidebarOrders interface {
	Next(window string, among sidebar.Among, back bool, where func() (sidebar.Where, error), move func(sidebar.Go) error) (sidebar.Go, error)
}

// ThreadNextDeps are thread.next's dependencies.
type ThreadNextDeps struct {
	// Orders are the windows' sidebars. Nil: thread.next fails, as with no window.
	Orders SidebarOrders
	// Layout is where the user is and what thread.next changes. Nil: it fails.
	Layout layoutstore.Store
	// Thread finds a thread's row in the sidebar (its creator's, for a child) and whether it
	// is archived or snoozed. Nil: every thread is its own row.
	Thread ThreadBackend
	// Emitter opens and closes a window's Needs you popup. Nil: none opens.
	Emitter Emitter
}

// ThreadNextResult is where thread.next went. It names that thread alone: the sidebar it chose
// from holds threads that its caller may not be shown.
type ThreadNextResult struct {
	Thread string `json:"thread,omitempty" doc:"The thread it went to; left out when there was none to go to."`
	Popup  bool   `json:"popup,omitempty" doc:"Its Needs you popup opened, and the focus stayed where it was."`
	// Revision is the layout's after the open, which the window waits for before it hands the
	// thread's prompt the keyboard.
	Revision int64 `json:"revision,omitempty" doc:"The layout's revision once the thread is open in it."`
}

// RegisterThreadNext registers thread.next.
func RegisterThreadNext(r *Registry, d ThreadNextDeps) error {
	return r.Register(d.command())
}

// command is thread.next: go to the next thread in the sidebar (back: the one above), or among
// those waiting for the user, or among the finished ones not seen yet. The window computes its
// sidebar's order and reports it (sidebar.Orders); the daemon chooses by it, from where its
// layout has the user now, and takes the user there, so a second press goes on from the first.
func (d ThreadNextDeps) command() Command {
	return Command{
		Name:        "thread.next",
		JSON:        reflect.TypeFor[ThreadNextResult](),
		Title:       "Next Thread",
		Description: "Go to the next thread in the window in front: the one below in its sidebar (back: above), or with among waiting the next waiting on you (its Needs you popup), with among done the one whose turn ended most recently and you have not seen. It goes by the order the window draws, and refuses when no window is open.",
		Category:    "View",
		// cmd+shift+] is `tab.focus next`, cmd+shift+[ `tab.focus previous`.
		Rows: []Row{
			{Args: map[string]string{"back": "true"}, Title: "Previous Thread", Description: "Select the thread above the current one in the sidebar."},
			// cmd+shift+n was free, cmd+shift+b too: a user's override already on one keeps it.
			{Args: map[string]string{"among": "waiting"}, Title: "Next Thread Needing You", Keybindings: []string{"cmd+shift+n"}, KeybindingsYield: true,
				Description: "Open the Needs you popup of the next thread waiting on you: a question, a permission or a plan to approve."},
			{Args: map[string]string{"among": "done"}, Title: "Next Finished Thread", Keybindings: []string{"cmd+shift+b"}, KeybindingsYield: true,
				Description: "Open the thread that finished most recently and you have not seen, in any space: its space is shown and its tab focused."},
		},
		Args: []ArgSpec{
			{Name: "among", Type: Enum, Enum: []string{"list", "waiting", "done"}, Positional: true,
				Description: "list: the sidebar (default); waiting: threads waiting on you; done: threads whose turn ended and you have not seen"},
			{Name: "back", Type: Bool, Description: "With list: the thread above instead"},
			focusArg,
			{Name: "window", Type: String, Internal: ForWindow, Description: "The window whose sidebar it goes by (its events stream's client id); default: the one in front"},
			{Name: "dismissed", Type: String, Internal: ForWindow, Description: "How many Needs you popups the user had closed in the window when it pressed; it goes back with the popup"},
		},
		Run: d.run,
	}
}

func (d ThreadNextDeps) run(ctx context.Context, uctx Context, a Args) (Result, error) {
	among := sidebar.Among(a.String("among"))
	if among == "" {
		among = sidebar.List
	}
	if a.Bool("back") && among != sidebar.List {
		return Result{}, InvalidArg("back", "back goes with the sidebar's list, not %s", among)
	}
	if err := onlyFocus(uctx, a, "thread.next"); err != nil {
		return Result{}, err
	}
	if d.Orders == nil || d.Layout == nil {
		return Result{}, connect.NewError(connect.CodeFailedPrecondition, sidebar.ErrNoWindow)
	}
	var commit layoutstore.Commit
	g, err := d.Orders.Next(a.String("window"), among, a.Bool("back"),
		func() (sidebar.Where, error) { return d.where(ctx) },
		func(g sidebar.Go) (err error) {
			commit, err = d.move(ctx, g, a.String("dismissed"))
			return err
		})
	switch {
	case errors.Is(err, sidebar.ErrNoWindow):
		return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%w: open the app first (code-foundry app open)", err))
	case err != nil:
		return Result{}, err
	}
	out := ThreadNextResult{Thread: g.Thread, Popup: g.Popup, Revision: int64(commit.Rev)}
	res := Result{JSON: out, LayoutRevision: out.Revision}
	if uctx.ActiveView == "" {
		switch {
		case g.Thread == "":
			res.Message = "no thread to go to"
		case g.Popup:
			res.Message = "opened the Needs you popup of thread " + g.Thread
		default:
			res.Message = "went to thread " + g.Thread
		}
	}
	return res, nil
}

// where is where the user is: the thread of the current space's focused tab, and its row in
// the sidebar (lib/inSidebar.ts sidebarAnchor).
func (d ThreadNextDeps) where(ctx context.Context) (sidebar.Where, error) {
	st := d.Layout.Snapshot().State
	var w sidebar.Where
	if sp := st.Space(st.CurrentSpace); sp != nil {
		for _, p := range core.Panes(sp.Root) {
			if tb := p.ActiveTab(); p.ID == sp.Focus && tb != nil {
				w.Thread = tb.Thread
			}
		}
	}
	anchor, err := d.anchor(ctx, w.Thread)
	w.Anchor = anchor
	return w, err
}

// anchor is id's row in the sidebar: id when the sidebar lists it, else its nearest creator that
// it lists (a thread is listed when no thread created it, or its creator is gone); "" for none.
func (d ThreadNextDeps) anchor(ctx context.Context, id string) (string, error) {
	if d.Thread == nil {
		return id, nil
	}
	seen := map[string]bool{}
	for id != "" && !seen[id] {
		seen[id] = true
		th, err := d.Thread.Get(ctx, id, false)
		switch {
		case connect.CodeOf(err) == connect.CodeNotFound:
			return "", nil
		case err != nil:
			return "", err
		}
		by := th.GetCreatedBy()
		if by == "" {
			return id, nil
		}
		switch _, err := d.Thread.Get(ctx, by, false); {
		case connect.CodeOf(err) == connect.CodeNotFound:
			return id, nil
		case err != nil:
			return "", err
		}
		id = by
	}
	return "", nil
}

// move takes the user to g: its Needs you popup, or the thread's tab, focused or opened as the
// window's own open does (thread.open --focus), with an open popup closed when it was a waiting
// round's.
func (d ThreadNextDeps) move(ctx context.Context, g sidebar.Go, dismissed string) (layoutstore.Commit, error) {
	if g.Popup {
		d.popup(g.Thread, g.PopupSeq, dismissed)
		return layoutstore.Commit{}, nil
	}
	op := &core.OpenThread{Thread: g.Thread, Focus: true}
	if d.Thread != nil {
		th, err := d.Thread.Get(ctx, g.Thread, false)
		if err != nil {
			return layoutstore.Commit{}, err
		}
		op.Archived = th.GetArchivedAt() != nil
		op.Snoozed = th.GetSnoozedUntil() != nil || th.GetSavedAt() != nil
	}
	c, err := d.Layout.Apply(ctx, op, layoutstore.ApplyOptions{})
	if err != nil {
		return c, layoutErr(err)
	}
	if g.PopupSeq != 0 {
		d.popup("", g.PopupSeq, "")
	}
	return c, nil
}

// popup opens thread's Needs you popup in the windows, or closes theirs for "". dismissed is
// the pressing window's (ViewNeedsPopup).
func (d ThreadNextDeps) popup(thread string, seq int64, dismissed string) {
	if d.Emitter == nil {
		return
	}
	params := map[string]string{"thread": thread, "seq": strconv.FormatInt(seq, 10)}
	if dismissed != "" {
		params["dismissed"] = dismissed
	}
	d.Emitter.Emit(&v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{Name: ViewNeedsPopup, Params: params}}})
}
