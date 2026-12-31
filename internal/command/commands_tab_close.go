package command

import (
	"context"
	"fmt"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// tabClose is tab.close: tabs by their ids, a thread's tab with its linked ones, or every other
// tab of a pane, which one layout op closes (core.CloseOtherTabs), so that one tab.reopen brings
// them all back.
func (l layout) tabClose() Command {
	tabs := positional(tabIDArg("The tabs (default: the focused one; from inside a thread, required)"))
	tabs.IDList, tabs.Repeatable = true, true
	return Command{
		Name: "tab.close", Title: "Close Tab", Category: layoutCategory,
		JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get", "terminal.list", "terminal.text"}},
		Description: "Close tabs (default: the focused one), a thread's tab (--thread), or every other tab of a tab's pane " +
			"(--others). The focus returns to what had it before. Closing a thread's tab puts its linked tabs away with it: " +
			"they are remembered and come back when it opens again, and the thread itself is not archived. Several tabs with a " +
			"terminal among them end its shell, so that asks first. Closed by the user (the app, or the CLI outside a thread), " +
			"tabs go in their space's reopen history (tab.reopen), those of --others as one entry.",
		Args: []ArgSpec{
			tabs,
			{Name: "thread", Type: String, ID: ThreadID, Description: "Close this thread's tab (`" + activeWord + "`: the active thread's, or your own)" + IDHelp},
			{Name: "others", Type: Bool, Description: "Close the other tabs of the tab's pane, and keep the tab"},
			nextThreadArg,
		},
		Keybindings: []string{"cmd+w"},
		Rows: []Row{
			{
				Args: map[string]string{"others": "true"}, Title: "Close Other Tabs",
				Description: "Close every other tab of the focused tab's pane. One Reopen Closed Tab brings them all back.",
			},
			{
				Args: map[string]string{"thread": activeWord}, Title: "Close Thread Tab", When: hasThread,
				Description: "Close the active thread's tab. Its linked tabs are remembered and come back when it opens again.",
			},
		},
		Confirm:       "Close these tabs?",
		ConfirmDetail: "A program is still running in one of them and ends.",
		ConfirmLabel:  "Close tabs",
		// An idle shell just closes: only a program that runs in one of them asks.
		ConfirmIf: func(ctx context.Context, uctx Context, a Args) bool {
			_, running, err := l.closing(ctx, uctx, a)
			return err == nil && len(running) > 0
		},
		DynamicConfirm: func(ctx context.Context, uctx Context, a Args) (string, string) {
			tabs, running, err := l.closing(ctx, uctx, a)
			if err != nil || len(running) == 0 {
				return "", ""
			}
			q := "Close " + plural(len(tabs), "tab") + "?"
			if len(running) == 1 {
				return q, running[0] + " is still running in one of them and ends."
			}
			return q, andWords(running) + " are still running in them and end."
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			switch {
			case a.Has("thread") && (a.Has("tab") || a.Bool("others")):
				return Result{}, InvalidArg("thread", "give tabs or --thread, not both: --thread closes the thread's tab")
			case a.Has("thread"):
				return l.closeThread(ctx, uctx, a)
			case a.Bool("others"):
				return l.closeOthers(ctx, uctx, a)
			}
			return l.closeTabs(ctx, uctx, a)
		},
	}
}

func (l layout) closeThread(ctx context.Context, uctx Context, a Args) (Result, error) {
	id, _, err := l.threadIn(ctx, uctx, a, "thread")
	if err != nil {
		return Result{}, err
	}
	// A close by the user is recorded for tab.reopen; a model's is not.
	c, err := l.apply(ctx, &core.CloseThread{Thread: id, Record: uctx.FromUser(), Next: a.String("next")}, !uctx.FromUser())
	if err != nil {
		return Result{}, err
	}
	return layoutResult(uctx, c, fmt.Sprintf("closed thread %s's tab%s", id, remembered(c.Result, ""))), nil
}

func (l layout) closeOthers(ctx context.Context, uctx Context, a Args) (Result, error) {
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	p, keep, err := l.kept(snap.State, uctx, a)
	if err != nil {
		return Result{}, err
	}
	c, err := l.apply(ctx, &core.CloseOtherTabs{Tab: keep.ID, Record: uctx.FromUser()}, !uctx.FromUser())
	if err != nil {
		return Result{}, err
	}
	n := len(c.Result.Closed)
	if n == 0 {
		return layoutResult(uctx, c, "pane "+p.ID+" has no other tabs"), nil
	}
	return layoutResult(uctx, c, fmt.Sprintf("closed %s in pane %s%s", plural(n, "other tab"), p.ID, remembered(c.Result, ""))), nil
}

// closeTabs closes the tabs that a names one after the other, all of them found before the first
// closes. One that went with the thread before it is not closed twice.
func (l layout) closeTabs(ctx context.Context, uctx Context, a Args) (Result, error) {
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	tabs, err := l.namedTabs(snap.State, uctx, a)
	if err != nil {
		return Result{}, err
	}
	var last Result
	changed := false
	var said []string
	for i, tb := range tabs {
		if i > 0 {
			if snap, err = l.state(); err != nil {
				return Result{}, err
			}
			if _, _, still := snap.State.FindTab(tb.ID); still == nil {
				continue
			}
		}
		var op core.Op = &core.CloseTab{Tab: tb.ID, Record: uctx.FromUser()}
		if tb.Kind == "thread" {
			op = &core.CloseThread{Thread: tb.Thread, Record: uctx.FromUser(), Next: a.String("next")}
		}
		c, err := l.apply(ctx, op, !uctx.FromUser())
		if err != nil {
			return Result{}, err
		}
		changed = changed || c.Changed
		last = layoutResult(uctx, c, "closed tab "+tb.ID+remembered(c.Result, " of its thread"))
		said = append(said, last.Message)
	}
	if len(said) > 1 {
		res := last.JSON.(pageapi.LayoutChange)
		res.Changed = changed
		last.JSON, last.Message = res, strings.Join(said, "\n")
	}
	return last, nil
}

// remembered says how many linked tabs a close put away, "" for none.
func remembered(r core.Result, whose string) string {
	n := len(r.Kept)
	if n == 0 {
		return ""
	}
	return "; " + plural(n, "linked tab") + whose + " remembered"
}

// namedTabs are the tabs that a names, or the focused one for the user.
func (l layout) namedTabs(st *core.State, uctx Context, a Args) ([]*core.Tab, error) {
	ids := splitList(a.String("tab"))
	if len(ids) == 0 {
		_, _, tb, err := l.tab(st, uctx, a, "tab")
		return []*core.Tab{tb}, err
	}
	tabs := make([]*core.Tab, len(ids))
	for i, id := range ids {
		var err error
		if _, _, tabs[i], err = tabByID(st, id); err != nil {
			return nil, err
		}
	}
	return tabs, nil
}

// kept is the tab that --others keeps, and its pane.
func (l layout) kept(st *core.State, uctx Context, a Args) (*core.Node, *core.Tab, error) {
	tabs, err := l.namedTabs(st, uctx, a)
	if err != nil {
		return nil, nil, err
	}
	if len(tabs) > 1 {
		return nil, nil, InvalidArg("tab", "--others keeps one tab, and %d are given", len(tabs))
	}
	_, p, tb, err := tabByID(st, tabs[0].ID)
	return p, tb, err
}

// closing is what tab.close is about to close when that is more than one tab the caller named by
// itself, and how many of them are terminals whose shells end. A terminal linked to a thread whose
// tab closes with them is put away with that thread and keeps running, so it does not count.
// (Ownership up a creator chain, which the layout store knows, is not followed: a terminal of a
// child thread whose lead's tab is among them counts as ending.)
func (l layout) closing(ctx context.Context, uctx Context, a Args) ([]*core.Tab, []string, error) {
	if a.Has("thread") {
		return nil, nil, nil
	}
	snap, err := l.state()
	if err != nil {
		return nil, nil, err
	}
	var tabs []*core.Tab
	if a.Bool("others") {
		p, keep, err := l.kept(snap.State, uctx, a)
		if err != nil {
			return nil, nil, err
		}
		tabs = slices.DeleteFunc(slices.Clone(p.Tabs), func(tb *core.Tab) bool { return tb.ID == keep.ID })
	} else if tabs, err = l.namedTabs(snap.State, uctx, a); err != nil || len(tabs) < 2 {
		return nil, nil, err
	}
	var threads []string
	for _, tb := range tabs {
		if tb.Kind == "thread" {
			threads = append(threads, tb.Thread)
		}
	}
	var ending []string
	for _, tb := range tabs {
		if tb.Kind == "terminal" && !(tb.IsLinked() && !tb.Stays && slices.Contains(threads, tb.Thread)) {
			ending = append(ending, tb.Params["terminal"])
		}
	}
	return tabs, l.running(ctx, ending), nil
}

// running are the command lines that run in the terminals ids (RunningIn), each once, in order.
func (l layout) running(ctx context.Context, ids []string) []string {
	if len(ids) == 0 || l.terminal == nil {
		return nil
	}
	all, err := l.terminal.List(ctx)
	if err != nil {
		return nil
	}
	var out []string
	for _, id := range ids {
		i := slices.IndexFunc(all, func(t *v1.Terminal) bool { return t.GetId() == id })
		if i < 0 {
			continue
		}
		if run := RunningIn(all[i], l.isShell == nil || l.isShell(id)); run != "" && !slices.Contains(out, run) {
			out = append(out, run)
		}
	}
	return out
}
