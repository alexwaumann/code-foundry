package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A thread's own tab: opening it (a sidebar click, the CLI), closing it from its space (its
// linked tabs are remembered and come back when it opens again) and moving it to another
// space with its linked tabs.

// layoutThreadArg is the thread a verb acts on; context-bound, so the app's active thread is
// its default there. From inside a thread it must be given (thread verbs default to the
// caller's own thread through $CODE_FOUNDRY_THREAD, which is not a layout default).
func layoutThreadArg(required bool) ArgSpec {
	s := ArgSpec{Name: "thread", Type: String, ID: ThreadID, Positional: true, Description: "The thread" + IDHelp}
	if required {
		s.Required = true
	} else {
		s.Context = ContextThread
		s.Description = "The thread (default: the active one; from inside a thread, required)" + IDHelp
	}
	return s
}

// threadOpenArg is thread.open's thread, which a page names too.
func threadOpenArg() ArgSpec {
	s := layoutThreadArg(true)
	s.Description += "; a plugin's page in a thread's tab has its id from its view"
	return s
}

// threadID is the thread a verb names, checked to exist.
func (l layout) threadID(ctx context.Context, uctx Context, a Args) (string, error) {
	id, _, err := l.namedThread(ctx, uctx, a)
	return id, err
}

// namedThread is the thread a verb names, checked to exist, and the thread itself (nil when
// there is no thread service to ask).
func (l layout) namedThread(ctx context.Context, uctx Context, a Args) (string, *v1.Thread, error) {
	return l.threadIn(ctx, uctx, a, "thread")
}

// threadIn is namedThread for a verb whose arg for the thread is called arg.
func (l layout) threadIn(ctx context.Context, uctx Context, a Args, arg string) (string, *v1.Thread, error) {
	id := a.String(arg)
	if id == "" || !a.Given(arg) {
		if err := implicit(uctx, arg, "thread"); err != nil {
			return "", nil, err
		}
	}
	if id == "" {
		return "", nil, InvalidArg(arg, "name a thread")
	}
	if l.thread != nil {
		res, err := l.thread.Get(ctx, id, false)
		switch {
		case err == nil:
			return id, res, nil
		case connect.CodeOf(err) != connect.CodeUnimplemented:
			return "", nil, err
		}
	}
	return id, nil, nil
}

// isChild reports whether another thread created th and that creator still exists (an archived
// one does): the sidebar rule's hidden child, which its lead manages, so the user's open of it
// may be a preview. A creator that is gone makes it a thread of the sidebar again.
func (l layout) isChild(ctx context.Context, th *v1.Thread) (bool, error) {
	by := th.GetCreatedBy()
	if by == "" || l.thread == nil {
		return false, nil
	}
	_, err := l.thread.Get(ctx, by, false)
	switch {
	case err == nil:
		return true, nil
	case connect.CodeOf(err) == connect.CodeNotFound:
		return false, nil
	default:
		return false, err
	}
}

// parentOf is from when from created th, directly or further up its creator chain (the user
// opened a child from its lead), else "".
func (l layout) parentOf(ctx context.Context, th *v1.Thread, from string) (string, error) {
	if l.thread == nil {
		return "", nil
	}
	seen := map[string]bool{}
	for by := th.GetCreatedBy(); by != "" && !seen[by]; {
		if by == from {
			return from, nil
		}
		seen[by] = true
		res, err := l.thread.Get(ctx, by, false)
		switch {
		case connect.CodeOf(err) == connect.CodeNotFound:
			return "", nil
		case err != nil:
			return "", err
		}
		by = res.GetCreatedBy()
	}
	return "", nil
}

func (l layout) threadCommands() []Command {
	return []Command{
		{
			Name: "thread.open", Title: "Open Thread", Category: layoutCategory,
			Page: &PageAction{Changes: []string{"layout.get"}, Navigation: true},
			JSON: reflect.TypeFor[pageapi.NavigationResult](),
			Description: "Open a thread's tab, or focus it when it is open: in the thread's space, in the focused pane when it has a thread " +
				"open, else in the nearest pane that has one, else in the focused pane (setting layout.smart_placement), in place of the " +
				"space's composer when that is all the space shows. An archived thread lives in no space: it opens in the current space. " +
				"The linked tabs it had open when it closed come back (a snoozed thread's when it wakes). The setting " +
				"layout.threads_open_as changes where it opens: under panes a pane shows one thread, and the thread replaces the one in " +
				"the focused thread pane (else the pane focused last that shows a thread; else it opens in a new pane on the left), " +
				"which closes as tab.close closes it, its linked tabs switching with it; under single every open replaces the space's " +
				"one thread pane; under tabs (the default) it opens as a tab as above.",
			// What a page gives (Page): the thread, an item and whether a click takes the user there.
			Args: []ArgSpec{
				threadOpenArg(),
				notForPages(paneIDArg("pane", "The pane its tab opens in, in the thread's space (an archived thread's: in that pane's space); under "+
					"layout.threads_open_as panes a pane without a thread gets it in a new pane on its left")),
				{Name: "index", Type: Int, CLIOnly: true, Description: "With --pane: its place in the strip, from 0 (default: after the active tab)"},
				notForPages(ArgSpec{Name: "beside", Type: String, ID: BesideID, Description: "In a new pane beside this pane, or beside the pane of this tab or of this thread's tab, " +
					"in the thread's space (default edge: right; refused when layout.threads_open_as is single)" + IDHelp}),
				notForPages(edgeArg("edge", "With --beside: the side it goes on, of that pane or tab's pane (default: right)")),
				notForPages(edgeArg("outer", "In a new pane on this edge of the whole pane area of the thread's space")),
				notForPages(ArgSpec{Name: sizeArg.Name, Type: sizeArg.Type, Description: sizeArg.Description + "; refused when layout.threads_open_as is single, " +
					"where every open replaces the thread shown"}),
				{Name: "preview", Type: Bool, CLIOnly: true, Description: "The user's own, without a place: an archived or snoozed thread, or a child (a thread " +
					"another thread created, while that creator exists), opens as the space's preview tab, replacing the last one, until the user keeps it, " +
					"or a move, a send or its surfaces keep it (otherwise a kept tab)"},
				{Name: "item", Type: String, Description: "Then show this message, scrolled to the top of the conversation in each window that shows the thread, or " +
					"when it next shows there: its id or its ordinal (#12), as thread.read gives them. A thread the user has on screen stays where they are " +
					"reading unless they are taken there (--focus), and the answer says so"},
				notForPages(ArgSpec{Name: "agent", Type: String, Description: "Then show one of the thread's subagent runs read-only in its place (prompt, work log, " +
					"report): its id from thread agents --json, or its start. A thread the user has on screen stays as it is unless they are taken " +
					"there (--focus), and the answer says so; one that is not shows the run when the user next selects it"}),
				navFocus(focusArg),
				{Name: "from", Type: String, ID: ThreadID, Internal: ForWindow, Description: "The thread the user opened it from: when that thread created it, under " +
					"layout.threads_open_as panes it opens beside that thread's pane instead of replacing a thread" + IDHelp},
			},
			NoPalette: true, NoKeybinding: true,
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				id, th, err := l.namedThread(ctx, uctx, a)
				if err != nil {
					return Result{}, err
				}
				if a.String("item") != "" && a.String("agent") != "" {
					return Result{}, InvalidArg("item", "--item is a message of the thread and --agent one of its subagent runs: give one")
				}
				var item string
				if ref := a.String("item"); ref != "" {
					if item, err = l.threadItem(ctx, id, ref); err != nil {
						return Result{}, err
					}
				}
				var run *v1.ThreadAgentRun
				if a.String("agent") != "" {
					if run, err = l.agentRun(ctx, id, a.String("agent")); err != nil {
						return Result{}, err
					}
				}
				op := &core.OpenThread{
					Thread: id, Pane: a.String("pane"), Archived: th.GetArchivedAt() != nil,
					Snoozed: th.GetSnoozedUntil() != nil || th.GetSavedAt() != nil, Preview: a.Bool("preview"),
				}
				if op.Preview {
					if op.Child, err = l.isChild(ctx, th); err != nil {
						return Result{}, err
					}
				}
				beside, edge, outer := a.String("beside"), a.String("edge"), a.String("outer")
				switch {
				case op.Preview && !uctx.FromUser():
					return Result{}, InvalidArg("preview", "only the user opens a preview; a thread or a page opens a kept tab")
				case op.Preview && (a.String("pane") != "" || beside != "" || outer != ""):
					return Result{}, InvalidArg("preview", "a preview opens where a thread's tab opens: no --pane, --beside or --outer")
				case a.String("pane") != "" && (beside != "" || outer != ""), beside != "" && outer != "":
					return Result{}, InvalidArg("pane", "give one of --pane, --beside (with --edge) or --outer")
				case edge != "" && beside == "":
					return Result{}, InvalidArg("edge", "--edge goes with --beside; an edge of the whole area is --outer")
				case a.Has("index") && a.String("pane") == "":
					return Result{}, InvalidArg("index", "--index goes with --pane")
				case a.Has("size") && beside == "" && outer == "":
					return Result{}, InvalidArg("size", "--size is that of a new pane: it goes with --beside or --outer")
				case beside != "" && edge == "" && !a.Has("size"):
					// Beside a pane, a tab or a thread, on its right: under panes beside that
					// thread's pane rather than in its place (internal/layout's OpenThread.Beside,
					// which takes a pane or a thread: a tab is given as its pane).
					snap, err := l.state()
					if err != nil {
						return Result{}, err
					}
					if _, p, tb := snap.State.FindTab(beside); tb != nil {
						beside = p.ID
					}
					op.Beside = beside
				case beside != "":
					snap, err := l.state()
					if err != nil {
						return Result{}, err
					}
					if op.Pane, err = l.paneOf(snap.State, beside); err != nil {
						return Result{}, err
					}
					op.Edge = edgeOf(a)
				case outer != "":
					op.Edge = core.Edge(outer)
				}
				if op.Size, err = size(a); err != nil {
					return Result{}, err
				}
				if a.Has("index") {
					i := a.Int("index")
					op.Index = &i
				}
				if from := a.String("from"); from != "" && from != id {
					if op.Parent, err = l.parentOf(ctx, th, from); err != nil {
						return Result{}, err
					}
				}
				focus := wantsFocus(uctx, a)
				op.Focus = focus
				// A thread the user has on screen keeps their place in it unless they are taken
				// there: read before the open, which may put it on screen.
				reading := !focus && l.onScreen(id)
				c, err := l.take(ctx, uctx, op, focus)
				if err != nil {
					return Result{}, err
				}
				what := "tab"
				if snap, err := l.state(); err == nil {
					if _, _, tb := snap.State.FindTab(c.Result.Tab); tb != nil && tb.Preview {
						what = "preview tab"
					}
				}
				msg := fmt.Sprintf("opened thread %s as %s %s in pane %s of space %s", id, what, c.Result.Tab, c.Result.Pane, c.Result.Space)
				if c.Result.Existing {
					msg = fmt.Sprintf("thread %s is open as %s %s in pane %s of space %s", id, what, c.Result.Tab, c.Result.Pane, c.Result.Space)
				}
				for _, tb := range c.Result.Closed {
					if tb.Kind == "thread" && !c.Result.Existing {
						msg += fmt.Sprintf("; thread %s's tab closed", tb.Thread)
					}
				}
				if c.Result.Collapsed {
					msg += " (folded: no room for another open pane)"
				}
				if n := len(c.Result.Back) + len(c.Result.Placed); n > 0 {
					msg += fmt.Sprintf("; %s came back", plural(n, "linked tab"))
				}
				// For a thread or the CLI that gives --focus: every window
				// shows the thread, selecting even a child hidden from the sidebar (Explicit). The
				// window's own open has it already.
				if a.Given("focus") && focus && !uctx.FromWindow() && l.emitter != nil {
					l.emitter.Emit(&v1.UiIntent{Intent: &v1.UiIntent_FocusThread_{FocusThread: &v1.UiIntent_FocusThread{ThreadId: id, Explicit: true}}})
				}
				// After the tab's own commit: a window then has the thread's tab when the scroll
				// comes, and one that does not show it does it once it does.
				switch {
				case item == "" || l.emitter == nil:
				case reading:
					msg += notMoved("item " + item)
				default:
					l.emitter.Emit(&v1.UiIntent{Intent: &v1.UiIntent_ShowThreadItem_{ShowThreadItem: &v1.UiIntent_ShowThreadItem{ThreadId: id, ItemId: item}}})
					msg += "; at item " + item
					if !focus {
						msg += " once the thread shows"
					}
				}
				switch {
				case run == nil || l.emitter == nil:
				case reading:
					msg += notMoved("subagent run " + run.GetId())
				default:
					l.emitter.Emit(&v1.UiIntent{Intent: &v1.UiIntent_ShowAgentRun_{ShowAgentRun: &v1.UiIntent_ShowAgentRun{ThreadId: id, RunId: run.GetId(), WhenSelected: !focus}}})
					if focus {
						msg += "; showing subagent run " + run.GetId()
					} else {
						msg += "; subagent run " + run.GetId() + " shows when the user next selects the thread"
					}
				}
				res := layoutResult(uctx, c, msg)
				res = navigated(res, c.Result.Existing, focus, c.Result.Tab, c.Rev)
				return res, nil
			},
		},
		{
			Name: "thread.space.move", Title: "Move Thread to Space", Category: layoutCategory,
			Page: &PageAction{Changes: []string{"layout.get", "thread.list", "undo.list"}},
			JSON: reflect.TypeFor[pageapi.SpaceMoveResult](),
			Description: "Move a thread to another space with its linked tabs in its space. An open thread's tab opens in that " +
				"space's focused pane; nothing switches spaces.",
			Args: []ArgSpec{
				threadsArg(),
				{Name: "space", Type: String, ID: SpaceID, Required: true, Description: "The space (an id, a unique id suffix, or its name)"},
			},
			NoKeybinding: true,
			Undo:         l.spaceMoveUndo(),
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				ids, err := targetThreads(uctx, a)
				if err != nil {
					return Result{}, err
				}
				if len(ids) > 1 {
					return l.moveThreadsToSpace(ctx, uctx, ids, a.String("space"))
				}
				id, err := l.threadID(ctx, uctx, a)
				if err != nil {
					return Result{}, err
				}
				opts, err := spaceMoveOptions(ctx, uctx)
				if err != nil {
					return Result{}, err
				}
				c, err := l.applyWith(ctx, &core.MoveThreadToSpace{Thread: id, Space: a.String("space")}, opts)
				if err != nil {
					return Result{}, err
				}
				res := layoutResult(uctx, c, fmt.Sprintf("thread %s is in space %s %q", id, a.String("space"), spaceName(l, a.String("space"))))
				res.JSON = pageapi.SpaceMoveResult{ThreadBatch: oneThread(id), Revision: int(c.Rev), Changed: c.Changed}
				return res, nil
			},
		},
	}
}

// moveThreadsToSpace is thread.space.move given several threads (the sidebar's bulk Move to space ▸ and
// a selection dropped on a space tab): one MoveThreadToSpace per thread, in order, past one
// that fails (eachThread); a thread that already lives there fails as it does alone. The ids
// are resolved by Invoke (an IDList arg), so a typo moves none.
func (l layout) moveThreadsToSpace(ctx context.Context, uctx Context, ids []string, space string) (Result, error) {
	var last layoutstore.Commit
	opts, err := spaceMoveOptions(ctx, uctx)
	if err != nil {
		return Result{}, err
	}
	res := eachThread(ctx, ids, "moved", func(ctx context.Context, id string) error {
		c, err := l.applyWith(ctx, &core.MoveThreadToSpace{Thread: id, Space: space}, opts)
		if err == nil {
			last = c
		}
		return err
	})
	res = afterCount(res, "moved", fmt.Sprintf(" to space %s %q", space, spaceName(l, space)))
	out, _ := res.JSON.(pageapi.ThreadBatch)
	res.JSON = pageapi.SpaceMoveResult{ThreadBatch: out, Revision: int(last.Rev), Changed: last.Changed}
	return res, nil
}

// spaceMoveOptions are how thread.space.move applies a move for uctx's call: each thread that
// it moves goes in the call's undo, in the transaction that saves the move (one undo however
// many threads move, one commit each), and a way back moves the thread only while it is in the
// space that the move it takes back left it in.
func spaceMoveOptions(ctx context.Context, uctx Context) (layoutstore.ApplyOptions, error) {
	opts := layoutstore.ApplyOptions{KeepFocus: !uctx.FromUser(), Parts: layoutstore.SpaceMoves}
	if p, ok := UndoingIn(ctx); ok {
		c, err := layoutstore.ParseSpaceMove(p)
		if err != nil {
			return opts, err
		}
		opts.Stands = c.Refuse
	}
	return opts, nil
}

// spaceMoveUndo is the undo of thread.space.move: each thread that it moved goes back to the
// space it was in with thread.space.move, whose linked tabs go with it again.
func (l layout) spaceMoveUndo() *Undo {
	return &Undo{
		Class: undo.Exact,
		Prepare: func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
			ids, err := targetThreads(c, a)
			if err != nil {
				return UndoPlan{}, err
			}
			to := "“" + cmp.Or(spaceName(l, a.String("space")), a.String("space")) + "”"
			if len(ids) > 1 {
				return UndoPlan{Label: fmt.Sprintf("Moved %d threads to %s", len(ids), to)}, nil
			}
			what := ids[0]
			if l.thread != nil {
				if t, err := l.thread.Get(ctx, ids[0], false); err == nil {
					what = "“" + threadNameOrID(t) + "”"
				}
			}
			return UndoPlan{Label: "Moved " + what + " to " + to}, nil
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) {
			c, err := layoutstore.ParseSpaceMove(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			snap, err := l.state()
			if err != nil {
				return undo.Moved, err.Error()
			}
			return c.StandsIn(snap.State)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			c, err := layoutstore.ParseSpaceMove(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "thread.space.move", Args: map[string]string{"thread": c.Thread, "space": c.From}}, nil
		},
	}
}

// notMoved is thread.open's word for what it did not show (an item, a subagent run): the user
// has the thread on screen and the call does not take them there, so their place stays.
func notMoved(what string) string {
	return "; " + what + " not shown: the user has the thread on screen and this call does not take them there, so " +
		"their place in it stays (--focus takes them there: give it when they asked for that)"
}

// agentRun is the subagent run of thread id that thread.open --agent names: its id, or its start.
func (l layout) agentRun(ctx context.Context, id, ref string) (*v1.ThreadAgentRun, error) {
	if l.thread == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, fmt.Errorf("this daemon shows no subagent runs"))
	}
	res, err := l.thread.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id}))
	if err != nil {
		return nil, err
	}
	return findAgentRun(res.Msg.GetSnapshot().GetAgents(), id, ref)
}

// threadItem is the id of thread id's item that thread.open --item names: its id, or its
// ordinal (#12), as thread.read reads it. NotFound for one the thread does not have.
func (l layout) threadItem(ctx context.Context, id, ref string) (string, error) {
	if l.thread == nil {
		return "", connect.NewError(connect.CodeUnimplemented, fmt.Errorf("this daemon shows no conversations"))
	}
	res, err := l.thread.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id, Query: &v1.ThreadItemsQuery{Item: ref}}))
	if err != nil {
		return "", err
	}
	items := res.Msg.GetPage().GetItems()
	if len(items) == 0 {
		return "", connect.NewError(connect.CodeNotFound, fmt.Errorf("the thread has no item %s", ref))
	}
	return items[0].GetId(), nil
}
