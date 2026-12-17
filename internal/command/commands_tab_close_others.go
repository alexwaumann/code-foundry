package command

import (
	"context"
	"fmt"
	"slices"

	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// closeOthersCommand is tab.close-others: every tab of a tab's pane but that one closes, in
// one layout op (core.CloseOtherTabs), so one tab.reopen brings them all back
// (docs/notes/tab-close-others.md). Every tab's context menu runs it.
func (l layout) closeOthersCommand() Command {
	return Command{
		Name: "tab.close-others", Title: "Close Other Tabs", Category: layoutCategory,
		JSON: layoutJSON,
		Description: "Close every other tab of a tab's pane (default: the focused tab's), keeping that tab. A thread's tab " +
			"among them closes the thread as thread.close does (its linked tabs are remembered, except the tab kept). A " +
			"terminal's tab among them ends its shell, so that asks first. Closed by the user (the app, or the CLI outside " +
			"a thread), they go in the reopen history as one entry: one tab.reopen brings them all back.",
		Args: []ArgSpec{positional(tabIDArg("The tab to keep (default: the focused one; from inside a thread, required)"))},
		// The user's tidying from a tab's menu; listing it put the guide over its budget (index_test.go).
		NoIndex:      true,
		Confirm:      "Close the other tabs of this pane? Their terminals end.",
		ConfirmLabel: "Close",
		ConfirmIf: func(_ context.Context, uctx Context, a Args) bool {
			_, ending, err := l.closingOthers(uctx, a)
			return err == nil && ending > 0
		},
		DynamicConfirm: func(_ context.Context, uctx Context, a Args) string {
			others, ending, err := l.closingOthers(uctx, a)
			if err != nil || ending == 0 {
				return ""
			}
			end := "ends"
			if ending > 1 {
				end = "end"
			}
			return fmt.Sprintf("Close %s? %s %s.", plural(len(others), "other tab"), plural(ending, "terminal"), end)
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			snap, err := l.state()
			if err != nil {
				return Result{}, err
			}
			_, p, tb, err := l.tab(snap.State, uctx, a, "tab")
			if err != nil {
				return Result{}, err
			}
			// A close by the user is recorded for tab.reopen; a model's is not.
			c, err := l.apply(ctx, &core.CloseOtherTabs{Tab: tb.ID, Record: uctx.FromUser()}, !uctx.FromUser())
			if err != nil {
				return Result{}, err
			}
			n := len(c.Result.Closed)
			if n == 0 {
				return layoutResult(uctx, c, "pane "+p.ID+" has no other tabs"), nil
			}
			msg := fmt.Sprintf("closed %s in pane %s", plural(n, "other tab"), p.ID)
			if k := len(c.Result.Kept); k > 0 {
				msg += fmt.Sprintf("; %s remembered", plural(k, "linked tab"))
			}
			return layoutResult(uctx, c, msg), nil
		},
	}
}

// closingOthers is the other tabs of the pane tab.close-others would close, and how many of
// them are terminals whose shells end. A terminal linked to a thread whose tab closes with
// them is put away with that thread and keeps running, so it does not count. (Ownership up
// a creator chain, which the layout store knows, is not followed: a terminal of a child
// thread whose lead's tab is among them counts as ending.)
func (l layout) closingOthers(uctx Context, a Args) ([]*core.Tab, int, error) {
	snap, err := l.state()
	if err != nil {
		return nil, 0, err
	}
	_, p, keep, err := l.tab(snap.State, uctx, a, "tab")
	if err != nil {
		return nil, 0, err
	}
	var others []*core.Tab
	var threads []string
	for _, tb := range p.Tabs {
		if tb.ID == keep.ID {
			continue
		}
		others = append(others, tb)
		if tb.Kind == "thread" {
			threads = append(threads, tb.Thread)
		}
	}
	ending := 0
	for _, tb := range others {
		if tb.Kind == "terminal" && !(tb.IsLinked() && !tb.Stays && slices.Contains(threads, tb.Thread)) {
			ending++
		}
	}
	return others, ending, nil
}
