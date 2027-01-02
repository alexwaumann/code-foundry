package command

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"connectrpc.com/connect"

	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func tabIDArg(desc string) ArgSpec {
	return ArgSpec{Name: "tab", Type: String, ID: TabID, Description: desc + IDHelp}
}

// tabCommands are tab.focus, tab.move, tab.close, tab.reopen and tab.rename.
func (l layout) tabCommands() []Command {
	return []Command{
		{
			Name: "tab.focus", Title: "Focus Tab", Category: layoutCategory,
			JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get"}},
			Description: "Make a tab active in its pane and give it the focus (switching to its space): the tab, or the next or the " +
				"previous one of a pane, going round its strip. From inside a thread without --focus it only becomes active in " +
				"its pane, unless that pane has the user's focus.",
			Args: []ArgSpec{
				positional(tabIDArg("The tab")),
				positional(ArgSpec{Name: "step", Type: Enum, Enum: []string{"next", "previous"}, Description: "The tab after the active one of a pane, or the one before it"}),
				paneIDArg("pane", "With next or previous: the pane (default: the focused one; from inside a thread, required)"),
				windowFocusArg,
			},
			NoPalette: true, NoKeybinding: true,
			Rows: []Row{
				{
					Args: map[string]string{"step": "next"}, Title: "Next Tab", Keybindings: []string{"cmd+shift+]"},
					Description: "Focus the next tab in the focused pane, going round the strip.",
				},
				{
					Args: map[string]string{"step": "previous"}, Title: "Previous Tab", Keybindings: []string{"cmd+shift+["},
					Description: "Focus the previous tab in the focused pane, going round the strip.",
				},
			},
			Run: l.tabFocus,
		},
		{
			Name: "tab.move", Title: "Move Tab", Category: layoutCategory,
			JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get"}},
			Description: "Move a tab (default: the focused one): into a pane's strip (--pane, at --index from 0), into a new pane " +
				"beside a pane or a tab (--beside with --edge; --edge alone splits it off its own pane), onto an edge of the " +
				"whole pane area (--outer), or to another space's focused pane (--space). A thread's own tab does not change " +
				"space: move the thread (thread.space.move).",
			Args: slices.Concat(
				[]ArgSpec{
					positional(tabIDArg("The tab to move (default: the focused one; from inside a thread, required)")),
					spaceArg("To this space: its focused pane, or with --outer its pane area"),
				},
				windowPlaceArgs(),
			),
			NoPalette: true, NoKeybinding: true,
			Rows: []Row{{
				Args: map[string]string{"edge": "right"}, Title: "Split Pane", Ask: []string{"edge"},
				Description: "Split the focused tab off its pane, into a new pane on an edge of it.",
			}},
			Run: l.tabMove,
		},
		l.tabClose(),
		l.reopenCommand(),
		{
			Name: "tab.rename", Title: "Rename Tab", Category: layoutCategory, Page: &PageAction{Changes: []string{"layout.get", "thread.list", "undo.list"}},
			JSON: layoutJSON,
			Description: "Rename a tab (default: the focused tab). A thread's tab renames the thread (as thread.rename; in the app, " +
				"inline in the sidebar); a terminal's tab takes a name of its own, kept until --auto gives it back its automatic " +
				"name. Other tabs are named by what they show.",
			Args: []ArgSpec{
				positional(tabIDArg("The tab (default: the focused one; from inside a thread, required)")),
				positional(ArgSpec{Name: "name", Type: String, Rest: true, Description: "The name; for a terminal, empty or --auto goes back to the automatic name"}),
				{Name: "auto", Type: Bool, Description: "Go back to the automatic name: a thread's is generated again, a terminal's is what runs in it"},
			},
			Keybindings: []string{"cmd+r"},
			Rows: []Row{{
				Args: map[string]string{"auto": "true"}, Title: "Name Tab Automatically", Keybindings: []string{"cmd+shift+r"},
				Description: "Give the focused tab its automatic name again: a thread's name is generated again from its overall task " +
					"(thread.rename --auto), a terminal's tab drops its own name for what runs in it.",
			}},
			NoIndex: true,
			Undo:    l.tabRenameUndo(),
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if a.Bool("auto") && a.String("name") != "" {
					return Result{}, InvalidArg("auto", "give a name or --auto, not both")
				}
				return l.renameTab(ctx, uctx, a, a.String("name"), a.Bool("auto"))
			},
		},
	}
}

func (l layout) tabFocus(ctx context.Context, uctx Context, a Args) (Result, error) {
	tab := a.String("tab")
	switch {
	case (tab != "") == a.Has("step"):
		return Result{}, InvalidArg("tab", "give one of a tab, next or previous")
	case tab != "" && a.Has("pane"):
		return Result{}, InvalidArg("pane", "--pane goes with next and previous: a tab is in one pane")
	case tab == "":
		snap, err := l.state()
		if err != nil {
			return Result{}, err
		}
		_, p, err := l.pane(snap.State, uctx, a, "pane")
		if err != nil {
			return Result{}, err
		}
		step := 1
		if a.String("step") == "previous" {
			step = -1
		}
		n := len(p.Tabs)
		tab = p.Tabs[(p.TabIndex(p.Active)+step+n)%n].ID
	}
	c, err := l.take(ctx, uctx, &core.FocusTab{Tab: tab}, wantsFocus(uctx, a))
	if err != nil {
		return Result{}, err
	}
	return layoutResult(uctx, c, "focused tab "+tab), nil
}

func (l layout) tabMove(ctx context.Context, uctx Context, a Args) (Result, error) {
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	_, from, tb, err := l.tab(snap.State, uctx, a, "tab")
	if err != nil {
		return Result{}, err
	}
	to, err := l.place(snap.State, a, from.ID)
	if err != nil {
		return Result{}, err
	}
	space := a.String("space")
	switch {
	case to == (place{}) && space == "":
		return Result{}, InvalidArg("pane", "give one of --pane, --beside (with --edge), --outer or --space")
	case to.Pane == from.ID && to.Edge != "" && len(from.Tabs) < 2:
		return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("pane %s has one tab: nothing to split off", from.ID))
	}
	c, err := l.take(ctx, uctx, &core.MoveTab{Tab: tb.ID, Space: space, Pane: to.Pane, Index: to.Index, Edge: to.Edge, Frac: to.Size}, wantsFocus(uctx, a))
	if err != nil {
		return Result{}, err
	}
	return layoutResult(uctx, c, fmt.Sprintf("moved tab %s to pane %s in space %s", tb.ID, c.Result.Pane, c.Result.Space)), nil
}

// renameTab is tab.rename. A thread's tab is the thread: its name is the
// thread's (thread.rename, with auto or not). A terminal's tab takes a manual name, and
// "" goes back to the automatic one. Any other kind is refused by the op.
func (l layout) renameTab(ctx context.Context, uctx Context, a Args, name string, auto bool) (Result, error) {
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	_, _, tb, err := l.tab(snap.State, uctx, a, "tab")
	if err != nil {
		return Result{}, err
	}
	if tb.Kind == "thread" {
		res, err := l.renameThread(ctx, tb.Thread, name, auto)
		if err == nil {
			// The layout stays as it is, and the tab shows the thread's new name.
			res.JSON = pageapi.LayoutChange{Revision: int(snap.Rev), Changed: true, TabID: tb.ID}
		}
		return res, err
	}
	c, err := l.apply(ctx, &core.RenameTab{Tab: tb.ID, Name: name}, !uctx.FromUser())
	if err != nil {
		return Result{}, err
	}
	msg := "tab " + tb.ID + " goes by its automatic name"
	if name != "" {
		msg = fmt.Sprintf("renamed tab %s to %q", tb.ID, name)
	}
	return layoutResult(uctx, c, msg), nil
}

// tabRenameUndo is tab.rename's undo. A thread's tab renames the thread, which its store
// records as for thread.rename (threadUndo), and which goes back the same way. Another tab's
// name records nothing, so it has none.
func (l layout) tabRenameUndo() *Undo {
	if l.thread == nil {
		return nil
	}
	return threadUndo(l.thread, func(ctx context.Context, c Context, a Args) (string, error) {
		snap, err := l.state()
		if err != nil {
			return "", err
		}
		_, _, tb, err := l.tab(snap.State, c, a, "tab")
		if err != nil {
			return "", err
		}
		if tb.Kind != "thread" {
			return "Renamed tab " + tb.ID, nil
		}
		return threadRenameLabel(ctx, l.thread, tb.Thread, a.String("name"), a.Bool("auto"))
	})
}

// renameThread names a thread from its tab: name, or with auto a generated one.
func (l layout) renameThread(ctx context.Context, thread, name string, auto bool) (Result, error) {
	if l.thread == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon cannot rename threads"))
	}
	if auto {
		res, err := l.thread.RegenerateName(ctx, thread)
		if err != nil {
			return Result{}, err
		}
		return Result{Message: "renamed thread " + threadLabel(res), JSON: res}, nil
	}
	if name == "" {
		return Result{}, InvalidArg("name", "a thread's tab is the thread: give a name, or --auto to generate one")
	}
	res, err := l.thread.Rename(ctx, thread, name)
	if err != nil {
		return Result{}, err
	}
	return Result{Message: "renamed thread " + threadLabel(res), JSON: res}, nil
}
