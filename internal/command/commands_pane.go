package command

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// direction is a side that a pane has neighbours on.
type direction struct {
	name, title string
	side        core.Edge
	// words say the side in a message.
	words string
	// letter and arrow are the direction's keys: ctrl+cmd+<key> focuses that way, with shift it
	// moves the pane.
	letter, arrow string
}

var directions = []direction{
	{"left", "Left", core.Left, "left of", "h", "arrowleft"}, {"down", "Down", core.Bottom, "below", "j", "arrowdown"},
	{"up", "Up", core.Top, "above", "k", "arrowup"}, {"right", "Right", core.Right, "right of", "l", "arrowright"},
}

// directionArg is a word of its own: `pane focus left`.
func directionArg(desc string) ArgSpec {
	s := ArgSpec{Name: "direction", Type: Enum, Positional: true, Description: desc}
	for _, d := range directions {
		s.Enum = append(s.Enum, d.name)
	}
	return s
}

// directionRows are a verb's four directions, each with its chords.
func directionRows(title, chord string, desc func(words string) string) []Row {
	var rows []Row
	for _, d := range directions {
		rows = append(rows, Row{
			Args: map[string]string{"direction": d.name}, Title: title + " " + d.title, Description: desc(d.words),
			Keybindings: []string{chord + d.letter, chord + d.arrow},
		})
	}
	return rows
}

func paneIDArg(name, desc string) ArgSpec {
	return ArgSpec{Name: name, Type: String, ID: PaneID, Description: desc + IDHelp}
}

// paneCommands are pane.focus, pane.move, pane.close and pane.resize.
func (l layout) paneCommands() []Command {
	return []Command{
		{
			Name: "pane.focus", Title: "Focus Pane", Category: layoutCategory,
			JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get"}},
			Description: "Give a pane the focus (its active tab takes the keyboard): the pane, or with a direction its neighbour " +
				"there (of several, the one focused last).",
			Args: []ArgSpec{
				positional(paneIDArg("pane", "The pane; with a direction, the one to look from (default: the focused one; from inside a thread, required)")),
				directionArg("Its neighbour on this side"),
				neighbourArg, windowFocusArg,
			},
			NoPalette: true, NoKeybinding: true, NoIndex: true,
			Rows: directionRows("Focus Pane", "cmd+ctrl+", func(words string) string {
				return "Give the focus to the pane " + words + " the focused pane (of several, the one focused last)."
			}),
			Run: l.paneFocus,
		},
		{
			Name: "pane.move", Title: "Move Pane", Category: layoutCategory,
			JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get", "thread.list"}},
			Description: "Move a whole pane: trade places with its neighbour in a direction, beside another pane (--beside with " +
				"--edge), into another pane's strip (--into, its tabs join at --index), onto an edge of the whole pane area " +
				"(--outer), or to another space (--space). A pane moved to another space goes whole: each thread whose tab it " +
				"holds moves there too, with its linked tabs (as thread.space.move).",
			Args: []ArgSpec{
				positional(paneIDArg("pane", "The pane to move (default: the focused one; from inside a thread, required)")),
				directionArg("Trade places with its neighbour on this side: each takes the other's place and size"),
				neighbourArg,
				besideArg("Put it beside this pane, or beside the pane of this tab or thread"),
				edgeArg("edge", "With --beside: the side it goes on (default: right)"),
				paneIDArg("into", "Merge its tabs into this pane's strip"),
				{Name: "index", Type: Int, Description: "With --into: where its tabs join the strip, from 0 (default: the end)"},
				edgeArg("outer", "Put it on this edge of the whole pane area"),
				spaceArg("Move it to this space"),
				sizeArg, windowFocusArg,
			},
			NoPalette: true, NoKeybinding: true,
			Rows: directionRows("Move Pane", "cmd+ctrl+shift+", func(words string) string {
				return "Swap the focused pane with the pane " + words + " it: each takes the other's place and size."
			}),
			Run: l.paneMove,
		},
		{
			Name: "pane.close", Title: "Close Pane", Category: layoutCategory,
			JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get", "terminal.list", "terminal.text"}},
			Description: "Close a pane and its tabs (default: the focused pane). Each thread in it closes as tab.close closes " +
				"it: its linked tabs are remembered and come back when it opens again. Closed by the user, the pane goes in its " +
				"space's reopen history (tab.reopen).",
			Args:        []ArgSpec{positional(paneIDArg("pane", "The pane (default: the focused one; from inside a thread, required)")), nextThreadArg},
			Keybindings: []string{"cmd+shift+w"},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				snap, err := l.state()
				if err != nil {
					return Result{}, err
				}
				_, p, err := l.pane(snap.State, uctx, a, "pane")
				if err != nil {
					return Result{}, err
				}
				// A close by the user is recorded for tab.reopen; a model's is not.
				c, err := l.apply(ctx, &core.ClosePane{Pane: p.ID, Record: uctx.FromUser(), Next: a.String("next")}, !uctx.FromUser())
				if err != nil {
					return Result{}, err
				}
				return layoutResult(uctx, c, fmt.Sprintf("closed pane %s (%s)", p.ID, plural(len(c.Result.Closed), "tab"))), nil
			},
		},
		{
			Name: "pane.resize", Title: "Resize Pane", Category: layoutCategory,
			JSON: layoutJSON, Page: &PageAction{Changes: []string{"layout.get"}},
			Description: "Give a pane a share of the split it is in, e.g. `pane resize p-3k2j7a9d 0.6`; the panes beside it share " +
				"the rest as they did. Or set the share of each child of a split, e.g. `pane resize s-9f4m2c7x 0.5,0.3,0.2` " +
				"(layout.get has the ids and the shares).",
			Args: []ArgSpec{
				{Name: "pane", Type: String, ID: PaneOrSplitID, Required: true, Positional: true, Description: "The pane, or a split" + IDHelp},
				{Name: "size", Type: String, Required: true, Positional: true, Description: "A pane's share of its split, between 0 and 1; a split's: one share per child, comma separated, which are scaled to sum to 1"},
			},
			NoPalette: true, NoKeybinding: true,
			Run: l.paneResize,
		},
	}
}

// neighbourArg is, from the window, which looked at what it draws, the pane in the direction.
var neighbourArg = func() ArgSpec {
	s := paneIDArg("to", "With a direction: the neighbour in the frame that the window draws (default: the one in the stored layout)")
	s.Internal = ForWindow
	return s
}()

// neighbour is the pane a direction goes to from the pane that a names, or "" with none, and why
// then.
func (l layout) neighbour(st *core.State, uctx Context, a Args) (from *core.Node, to, why string, err error) {
	sp, p, err := l.pane(st, uctx, a, "pane")
	if err != nil {
		return nil, "", "", err
	}
	if to := a.String("to"); to != "" {
		return p, to, "", nil
	}
	d := directions[slices.IndexFunc(directions, func(d direction) bool { return d.name == a.String("direction") })]
	vp := l.store.Viewport()
	to = core.Rects(sp.Root, vp.Width, vp.Height).Neighbour(sp.Root, p.ID, d.side, sp.MRU)
	if to == "" {
		why = fmt.Sprintf("no pane %s pane %s", d.words, p.ID)
	}
	return p, to, why, nil
}

func (l layout) paneFocus(ctx context.Context, uctx Context, a Args) (Result, error) {
	if err := onlyFocus(uctx, a, "pane.focus"); err != nil {
		return Result{}, err
	}
	to := a.String("pane")
	if a.Has("direction") {
		snap, err := l.state()
		if err != nil {
			return Result{}, err
		}
		var why string
		if _, to, why, err = l.neighbour(snap.State, uctx, a); err != nil {
			return Result{}, err
		}
		if to == "" {
			return cliOnly(uctx, why), nil
		}
	}
	if to == "" {
		return Result{}, InvalidArg("pane", "name a pane, or a direction to go from the focused one")
	}
	c, err := l.take(ctx, uctx, &core.FocusPane{Pane: to}, true)
	if err != nil {
		return Result{}, err
	}
	return layoutResult(uctx, c, "focused pane "+to), nil
}

// cliOnly is a result whose message only the CLI prints (a key that finds nothing to do
// says nothing in the app).
func cliOnly(uctx Context, msg string) Result {
	if uctx.ActiveView != "" {
		return Result{}
	}
	return Result{Message: msg}
}

func (l layout) paneMove(ctx context.Context, uctx Context, a Args) (Result, error) {
	f, err := size(a)
	if err != nil {
		return Result{}, err
	}
	given := 0
	for _, n := range []string{"direction", "beside", "into", "outer", "space"} {
		if a.String(n) != "" {
			given++
		}
	}
	switch {
	case given != 1:
		return Result{}, InvalidArg("direction", "give one of a direction, --beside (with --edge), --into, --outer or --space")
	case a.Has("edge") && !a.Has("beside"):
		return Result{}, InvalidArg("edge", "--edge goes with --beside; an edge of the whole pane area is --outer")
	case a.Has("index") && !a.Has("into"):
		return Result{}, InvalidArg("index", "--index goes with --into")
	case a.Has("size") && !a.Has("beside") && !a.Has("outer"):
		return Result{}, InvalidArg("size", "--size goes with --beside or --outer")
	}
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	if a.Has("direction") {
		p, to, why, err := l.neighbour(snap.State, uctx, a)
		if err != nil {
			return Result{}, err
		}
		if to == "" {
			return cliOnly(uctx, why), nil
		}
		// A trade moves no focus: the pane keeps it in its new place.
		c, err := l.apply(ctx, &core.SwapPane{Pane: p.ID, Target: to}, !uctx.FromUser())
		if err != nil {
			return Result{}, err
		}
		return layoutResult(uctx, c, fmt.Sprintf("swapped pane %s with %s", p.ID, to)), nil
	}
	_, p, err := l.pane(snap.State, uctx, a, "pane")
	if err != nil {
		return Result{}, err
	}
	var op core.Op
	switch {
	case a.Has("beside"):
		target, err := l.paneOf(snap.State, a.String("beside"))
		if err != nil {
			return Result{}, err
		}
		op = &core.MovePane{Pane: p.ID, Target: target, Edge: edgeOf(a), Frac: f}
	case a.Has("into"):
		var idx *int
		if a.Has("index") {
			i := a.Int("index")
			idx = &i
		}
		op = &core.MergePane{Pane: p.ID, Target: a.String("into"), Index: idx}
	case a.Has("outer"):
		op = &core.MovePane{Pane: p.ID, Edge: core.Edge(a.String("outer")), Frac: f}
	default:
		op = &core.MovePane{Pane: p.ID, Space: a.String("space")}
	}
	c, err := l.take(ctx, uctx, op, wantsFocus(uctx, a))
	if err != nil {
		return Result{}, err
	}
	return layoutResult(uctx, c, fmt.Sprintf("moved pane %s (now pane %s in space %s)", p.ID, c.Result.Pane, c.Result.Space)), nil
}

func (l layout) paneResize(ctx context.Context, uctx Context, a Args) (Result, error) {
	var sizes []float64
	for _, part := range strings.Split(a.String("size"), ",") {
		f, err := strconv.ParseFloat(strings.TrimSpace(part), 64)
		if err != nil {
			return Result{}, InvalidArg("size", "size %q: a number, or comma-separated numbers", a.String("size"))
		}
		sizes = append(sizes, f)
	}
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	id := a.String("pane")
	op := &core.SetSizes{Split: id, Sizes: sizes}
	if _, split := snap.State.FindSplit(id); split == nil {
		if op, err = paneShare(snap.State, id, sizes); err != nil {
			return Result{}, err
		}
	}
	c, err := l.apply(ctx, op, !uctx.FromUser())
	if err != nil {
		return Result{}, err
	}
	return layoutResult(uctx, c, "resized "+id), nil
}

// paneShare gives pane id share[0] of its split, its siblings keeping their proportions in the
// rest.
func paneShare(st *core.State, id string, share []float64) (*core.SetSizes, error) {
	sp, p := st.FindPane(id)
	if p == nil {
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no pane or split %s", id))
	}
	if len(share) != 1 || !(share[0] > 0 && share[0] < 1) {
		return nil, InvalidArg("size", "a pane takes one share, between 0 and 1; its split takes one for each child")
	}
	split, at := parentOf(sp.Root, id)
	if split == nil {
		return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("pane %s has its space to itself: there is nothing to share", id))
	}
	op := &core.SetSizes{Split: split.ID, Sizes: slices.Clone(split.Sizes)}
	rest := 0.0
	for i, s := range split.Sizes {
		if i != at {
			rest += s
		}
	}
	for i := range op.Sizes {
		op.Sizes[i] *= (1 - share[0]) / rest
	}
	op.Sizes[at] = share[0]
	return op, nil
}

// parentOf is the split under n that has pane id as a child, and its place there.
func parentOf(n *core.Node, id string) (*core.Node, int) {
	if n == nil {
		return nil, 0
	}
	for i, k := range n.Kids {
		if k.ID == id {
			return n, i
		}
		if split, at := parentOf(k, id); split != nil {
			return split, at
		}
	}
	return nil, 0
}
