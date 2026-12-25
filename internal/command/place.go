package command

import (
	"fmt"
	"strconv"

	"connectrpc.com/connect"

	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// Where a verb puts a tab is said the same way everywhere: `--pane` with `--index`, a place in
// a pane's strip; or `--beside` a tab, a pane or a thread with `--edge`, a new pane there; or `--outer`, a
// new pane on an edge of the whole pane area; with `--size` for a new pane, and `--focus`.

// placeArgs are those arguments, for a verb that puts a tab somewhere. --focus is last.
func placeArgs() []ArgSpec {
	return []ArgSpec{
		paneIDArg("pane", "Into this pane's strip"),
		{Name: "index", Type: Int, Description: "With --pane: its place in the strip, from 0 (default: the end)"},
		besideArg("Into a new pane beside this pane, or beside the pane of this tab or of this thread's tab"),
		edgeArg("edge", "With --beside: the side it goes on (default: right)"),
		edgeArg("outer", "Into a new pane on this edge of the whole pane area"),
		sizeArg, focusArg,
	}
}

// windowPlaceArgs are placeArgs for a window verb that a page calls with all of them: its
// --focus takes the user there only after a click in the page.
func windowPlaceArgs() []ArgSpec {
	out := placeArgs()
	for i := range out {
		if out[i].Name == focusArg.Name {
			out[i] = windowFocusArg
		}
	}
	return out
}

// placeArgsNotForPages are placeArgs for a verb that a page calls without them: a page names
// no pane, and takes no focus.
func placeArgsNotForPages() []ArgSpec {
	out := placeArgs()
	for i := range out {
		out[i] = notForPages(out[i])
	}
	return out
}

// placeArgsFocusForPages are placeArgs for a verb that a page calls with --focus alone, as
// thread.open: a page names no pane, and says whether the user is taken to the tab.
func placeArgsFocusForPages() []ArgSpec {
	out := placeArgs()
	for i := range out {
		if out[i].Name != focusArg.Name {
			out[i] = notForPages(out[i])
		}
	}
	return out
}

// place is where placeArgs say: at Index in Pane (nil: the end); or, with an Edge, in a new pane
// on that edge of Pane, or of the whole pane area without one, which takes Size of the room (0:
// the default). The ops of internal/layout take it as these four. The zero place is none given.
type place struct {
	Pane  string
	Index *int
	Edge  core.Edge
	Size  float64
}

// place reads placeArgs. own, when set, is the pane that --edge is of when nothing else says:
// that of the tab which moves.
func (l layout) place(st *core.State, a Args, own string) (place, error) {
	var p place
	var err error
	if p.Size, err = size(a); err != nil {
		return place{}, err
	}
	pane, beside, outer := a.String("pane"), a.String("beside"), a.String("outer")
	switch {
	case pane != "" && beside != "", pane != "" && outer != "", beside != "" && outer != "":
		return place{}, InvalidArg("pane", "give one of --pane, --beside (with --edge) or --outer")
	case pane != "":
		p.Pane = pane
	case beside != "":
		if p.Pane, err = l.paneOf(st, beside); err != nil {
			return place{}, err
		}
		p.Edge = edgeOf(a)
	case outer != "":
		p.Edge = core.Edge(outer)
	case a.Has("edge") && own != "":
		p.Pane, p.Edge = own, edgeOf(a)
	}
	switch {
	case a.Has("edge") && (pane != "" || outer != "" || p.Pane == ""):
		return place{}, InvalidArg("edge", "--edge goes with --beside; an edge of the whole pane area is --outer")
	case a.Has("index") && pane == "":
		return place{}, InvalidArg("index", "--index goes with --pane")
	case a.Has("size") && p.Edge == "":
		return place{}, InvalidArg("size", "--size is that of a new pane: it goes with --beside or --outer")
	case a.Has("index"):
		i := a.Int("index")
		p.Index = &i
	}
	return p, nil
}

// edgeOf is --edge, the right one by default.
func edgeOf(a Args) core.Edge {
	if e := a.String("edge"); e != "" {
		return core.Edge(e)
	}
	return core.Right
}

// paneOf is the pane that id, a tab's, a pane's or a thread's, names: a thread's is that of
// its own tab, which must be open.
func (l layout) paneOf(st *core.State, id string) (string, error) {
	if _, p := st.FindPane(id); p != nil {
		return p.ID, nil
	}
	if _, p, tb := st.FindTab(id); tb != nil {
		return p.ID, nil
	}
	if tab := core.ThreadTab(st, id); tab != "" {
		if _, p, _ := st.FindTab(tab); p != nil {
			return p.ID, nil
		}
	}
	return "", connect.NewError(connect.CodeNotFound, fmt.Errorf("no tab or pane %s, nor a thread whose tab is open", id))
}

// edgeArg is an edge of a pane or of the whole pane area.
func edgeArg(name, desc string) ArgSpec {
	return ArgSpec{Name: name, Type: Enum, Enum: []string{"left", "right", "top", "bottom"}, Description: desc}
}

func besideArg(desc string) ArgSpec {
	return ArgSpec{Name: "beside", Type: String, ID: BesideID, Description: desc + IDHelp}
}

// sizeArg is the share of the room a new pane takes.
var sizeArg = ArgSpec{Name: "size", Type: String, Description: "The share of the room the new pane takes, between 0 and 1 (default: half)"}

func size(a Args) (float64, error) {
	v := a.String("size")
	if v == "" {
		return 0, nil
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || !(f > 0 && f < 1) {
		return 0, InvalidArg("size", "--size %q: a number between 0 and 1", v)
	}
	return f, nil
}
