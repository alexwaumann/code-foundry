package command

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The window shell's layout as commands (docs/ARCHITECTURE.md): spaces, panes, tabs and a
// thread's own tab. Every verb runs one op of internal/layout through the layout store,
// which serialises them, lays panes out in the viewport the last window reported and
// publishes the result; the window only renders it.
//
// Two rules make the same verbs safe for a model:
//   - From inside a thread (a thread's CLI, a page or a plugin: not Context.FromUser) a verb
//     acts only on the ids it is given. The user's focused space, pane or tab is not a
//     default there: the call is refused, and `layout get` lists the ids.
//   - From inside a thread a verb never moves the user's focus unless --focus is given: the
//     op runs with KeepFocus, so a tab it opens or moves becomes active in its own pane and
//     waits behind the focused tab in the focused pane. A verb whose only effect is to move
//     the focus (space.focus, pane.focus) is refused without --focus.

// layoutCategory is the palette group and the guide topic (`code-foundry guide layout`).
const layoutCategory = "Layout"

// LayoutDeps back the layout commands.
type LayoutDeps struct {
	// Layout is the layout store. Nil registers the commands failing with Unimplemented.
	Layout layoutstore.Store
	// Thread checks the thread a verb names, lists and archives the threads of a space
	// being removed, and names threads in layout.get. Nil: unchecked, nothing archived,
	// threads shown by id.
	Thread ThreadBackend
	// Settings reads layout.thread_info, the info card of a thread never toggled, for
	// thread.info's toggle. Nil: shown.
	Settings SettingsBackend
	// Emitter shows a subagent run (thread.open --agent) and a thread that a thread or the CLI
	// brings to the user (thread.open --focus). Nil: neither is sent.
	Emitter Emitter
	// Viewed reports whether a window shows a thread now (PresenceDeps.Viewed): thread.open
	// does not move what the user is reading without --focus. Nil: no thread is on screen.
	Viewed func(threadID string) bool
	// Projects and Workspaces find the project and the workspace that composer.open names.
	// Nil: the value is taken as an id.
	Projects   ProjectLister
	Workspaces WorkspaceLister
	// Whole is the layout as the window models it, for layout.window (api.LayoutMessage). Nil:
	// layout.window fails with Unimplemented.
	Whole func() *v1.Layout
	// Terminal and IsShell say what runs in the terminals that closing tabs ends (RunningIn), which
	// tab.close asks about. Nil Terminal: nothing is known to run, and closing asks nothing.
	Terminal TerminalBackend
	IsShell  func(id string) bool
}

// layout is what every layout command runs against.
type layout struct {
	store      layoutstore.Store
	thread     ThreadBackend
	settings   SettingsBackend
	emitter    Emitter
	viewed     func(threadID string) bool
	projects   ProjectLister
	workspaces WorkspaceLister
	terminal   TerminalBackend
	isShell    func(id string) bool
}

// onScreen reports whether a window shows thread id now.
func (l layout) onScreen(id string) bool {
	return l.viewed != nil && l.viewed(id)
}

var errNoLayout = connect.NewError(connect.CodeUnimplemented, errors.New("this daemon keeps no layout"))

// state is the layout now.
func (l layout) state() (*layoutstore.Snapshot, error) {
	if l.store == nil {
		return nil, errNoLayout
	}
	return l.store.Snapshot(), nil
}

// apply runs op. keep runs it without moving the user's focus.
func (l layout) apply(ctx context.Context, op core.Op, keep bool) (layoutstore.Commit, error) {
	return l.applyWith(ctx, op, layoutstore.ApplyOptions{KeepFocus: keep})
}

// take runs op for a verb that takes the user's focus when focus is set (wantsFocus): then the
// keyboard goes there too (takesKeyboard), else the op keeps the user's focus where it is.
func (l layout) take(ctx context.Context, uctx Context, op core.Op, focus bool) (layoutstore.Commit, error) {
	return l.applyWith(ctx, op, layoutstore.ApplyOptions{KeepFocus: !focus, Keyboard: takesKeyboard(uctx, focus)})
}

// takesKeyboard is whether a call that moves the user's focus (focus) asks the windows to move
// the keyboard there (layoutstore.ApplyOptions.Keyboard): the user's CLI, --focus, a page just
// after a click. Not a window's own controls, which move their keyboard themselves; and nothing
// that moves the focus by itself, as a closing tab does.
func takesKeyboard(uctx Context, focus bool) bool {
	return focus && !uctx.FromWindow()
}

func (l layout) applyWith(ctx context.Context, op core.Op, opts layoutstore.ApplyOptions) (layoutstore.Commit, error) {
	if l.store == nil {
		return layoutstore.Commit{}, errNoLayout
	}
	c, err := l.store.Apply(ctx, op, opts)
	if err != nil {
		return c, layoutErr(err)
	}
	return c, nil
}

// layoutErr maps internal/layout's errors to Connect codes, as internal/api does: a refusal
// is the caller's mistake (exit 2), not a failure.
func layoutErr(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, core.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, core.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, core.ErrAlreadyExists):
		code = connect.CodeAlreadyExists
	case errors.Is(err, core.ErrFailedPrecondition):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, layoutstore.ErrClosed):
		code = connect.CodeUnavailable
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	if core.IsNoRoom(err) {
		// The reason alone, as the user reads it.
		return connect.NewError(code, errors.New(core.NoRoom))
	}
	return refuse.Connect(code, err)
}

// navFocus is a --focus that a page gives too, for a command a page calls as a navigation
// (PageAction.Navigation): a page takes the user there only when they clicked in it
// (plugin.ToOwnTab), so its false is all that it decides.
func navFocus(a ArgSpec) ArgSpec {
	a.Description += ". A page takes the user there only when they clicked in it, and not with false"
	return a
}

// windowFocusArg is focusArg for a window verb that a page calls: a page takes the user there
// only after a click in it (plugin.MovesFocus).
var windowFocusArg = navFocus(focusArg)

// focusArg is the --focus flag of every layout verb that can move the user's focus.
var focusArg = ArgSpec{
	Name: "focus", Type: Bool,
	Description: "Take the user's focus there. Default: yes from the app and from the CLI outside a thread; from inside a thread, " +
		"only with this flag, and only when the user asked to be taken there",
}

// wantsFocus is whether the call moves the user's focus: --focus when given, else only the
// user in person.
func wantsFocus(uctx Context, a Args) bool {
	if a.Given("focus") {
		return a.Bool("focus")
	}
	return uctx.FromUser()
}

// onlyFocus refuses a verb that does nothing but move the focus from inside a thread
// without --focus, and from a page without a click (plugin.MovesFocus).
func onlyFocus(uctx Context, a Args, verb string) error {
	if wantsFocus(uctx, a) {
		return nil
	}
	if uctx.Origin == OriginPage || uctx.Origin == OriginPlugin {
		return connect.NewError(connect.CodeFailedPrecondition,
			fmt.Errorf("%s only moves the user's focus: a page does that only just after a click in it, and not with focus false", verb))
	}
	return connect.NewError(connect.CodeFailedPrecondition,
		fmt.Errorf("%s only moves the user's focus; from inside a thread pass --focus, and only when the user asked to be taken there", verb))
}

// implicit refuses a default from the user's focus for a call from inside a thread.
func implicit(uctx Context, arg, noun string) error {
	if uctx.FromUser() {
		return nil
	}
	return InvalidArg(arg, "from inside a thread, name the %s (--%s): the user's focused %s is not yours to act on; "+
		"`code-foundry layout get` lists the ids", noun, arg, noun)
}

// spaceArg is the --space of a verb acting on one space (default: the current one).
func spaceArg(desc string) ArgSpec {
	return ArgSpec{Name: "space", Type: String, ID: SpaceID, Description: desc + " (an id, a unique id suffix, or its name)"}
}

// space is the space a verb acts on: arg's value, else the current space for the user.
func (l layout) space(st *core.State, uctx Context, a Args, arg string) (*core.Space, error) {
	id := a.String(arg)
	if id == "" {
		if err := implicit(uctx, arg, "space"); err != nil {
			return nil, err
		}
		id = st.CurrentSpace
	}
	sp := st.Space(id)
	if sp == nil {
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no space %s", id))
	}
	return sp, nil
}

// focused is the current space and its focused pane, the default of a pane or tab arg for
// the user; from inside a thread the arg is refused instead (implicit).
func focused(st *core.State, uctx Context, arg, noun string) (*core.Space, *core.Node, error) {
	if err := implicit(uctx, arg, noun); err != nil {
		return nil, nil, err
	}
	sp := st.Space(st.CurrentSpace)
	if sp == nil || sp.Focus == "" {
		return nil, nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the current space has no pane"))
	}
	_, p := st.FindPane(sp.Focus)
	return sp, p, nil
}

// pane is the pane a verb acts on: arg's value, else the current space's focused pane for
// the user.
func (l layout) pane(st *core.State, uctx Context, a Args, arg string) (*core.Space, *core.Node, error) {
	id := a.String(arg)
	if id == "" {
		return focused(st, uctx, arg, "pane")
	}
	sp, p := st.FindPane(id)
	if p == nil {
		return nil, nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no pane %s", id))
	}
	return sp, p, nil
}

// tab is the tab a verb acts on: arg's value, else the focused tab for the user.
func (l layout) tab(st *core.State, uctx Context, a Args, arg string) (*core.Space, *core.Node, *core.Tab, error) {
	id := a.String(arg)
	if id == "" {
		sp, p, err := focused(st, uctx, arg, "tab")
		if err != nil {
			return nil, nil, nil, err
		}
		if tb := p.ActiveTab(); tb != nil {
			return sp, p, tb, nil
		}
		return nil, nil, nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("no tab has the focus"))
	}
	return tabByID(st, id)
}

func tabByID(st *core.State, id string) (*core.Space, *core.Node, *core.Tab, error) {
	sp, p, tb := st.FindTab(id)
	if tb == nil {
		// Opened by a thread that is not on screen: its tab as any other, in no pane yet.
		if tb = st.OpenedTab(id); tb != nil {
			return st.Space(st.SpaceOf(tb.Thread)), &core.Node{}, tb, nil
		}
		return nil, nil, nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no tab %s", id))
	}
	return sp, p, tb, nil
}

// layoutJSON is the --json of the verbs that change the layout.
var layoutJSON = reflect.TypeFor[pageapi.LayoutChange]()

// layoutResult is a commit's result, with msg for the CLI only (the app shows the change).
func layoutResult(uctx Context, c layoutstore.Commit, msg string) Result {
	res := Result{JSON: layoutChange(c), LayoutRevision: int64(c.Rev), LayoutTab: c.Result.Tab}
	if uctx.ActiveView == "" {
		if !c.Changed {
			msg += " (nothing changed)"
		}
		res.Message = msg
	}
	return res
}

// layoutChange is what a commit says of itself to a script.
func layoutChange(c layoutstore.Commit) pageapi.LayoutChange {
	return pageapi.LayoutChange{
		Revision: int(c.Rev), Changed: c.Changed, SpaceID: c.Result.Space, PaneID: c.Result.Pane, TabID: c.Result.Tab,
		Existing: c.Result.Existing, Collapsed: c.Result.Collapsed, DraftID: c.Result.Draft, NextThreadID: c.Result.Next,
	}
}

// layoutIDs lists the ids of one kind of thing in the layout now.
func (l layout) ids(each func(st *core.State, add func(string))) IDLister {
	return func(context.Context) ([]string, error) {
		snap, err := l.state()
		if err != nil {
			return nil, err
		}
		var out []string
		each(snap.State, func(id string) { out = append(out, id) })
		return out, nil
	}
}

func eachNode(st *core.State, f func(*core.Node)) {
	for _, sp := range st.Spaces {
		var walk func(n *core.Node)
		walk = func(n *core.Node) {
			if n == nil {
				return
			}
			f(n)
			for _, k := range n.Kids {
				walk(k)
			}
		}
		walk(sp.Root)
	}
}

// resolveSpace turns a space reference into its id: the id, a unique suffix of one, or a
// name (case does not matter).
func (l layout) resolveSpace(_ context.Context, arg, ref string) (string, error) {
	snap, err := l.state()
	if err != nil {
		return "", err
	}
	var byName, bySuffix []string
	for _, sp := range snap.State.Spaces {
		switch {
		case sp.ID == ref:
			return ref, nil
		case strings.EqualFold(sp.Name, ref):
			byName = append(byName, sp.ID)
		case len(ref) >= MinIDSuffix && strings.HasSuffix(sp.ID, ref):
			bySuffix = append(bySuffix, sp.ID)
		}
	}
	for _, ids := range [][]string{byName, bySuffix} {
		switch len(ids) {
		case 0:
			continue
		case 1:
			return ids[0], nil
		default:
			return "", InvalidArg(arg, "%q names %d spaces (%s); pass an id", ref, len(ids), strings.Join(ids, ", "))
		}
	}
	return "", connect.NewError(connect.CodeNotFound, fmt.Errorf("no space %q (`code-foundry layout get` lists them)", ref))
}

// RegisterLayout registers the layout commands: layout.get, layout.window, space.*, pane.*, tab.*,
// thread.open, thread.space.move, composer.open and composer.draft.*, and the tab, pane, split,
// space and draft id kinds they take.
func RegisterLayout(r *Registry, d LayoutDeps) error {
	l := layout{store: d.Layout, thread: d.Thread, settings: d.Settings, emitter: d.Emitter, viewed: d.Viewed, projects: d.Projects, workspaces: d.Workspaces,
		terminal: d.Terminal, isShell: d.IsShell}
	r.SetIDLister(TabID, l.ids(func(st *core.State, add func(string)) {
		eachNode(st, func(n *core.Node) {
			for _, tb := range n.Tabs {
				add(tb.ID)
			}
		})
		for _, ts := range st.Threads {
			for _, o := range ts.Opened {
				if st.OpenedTab(o.Tab) != nil {
					add(o.Tab)
				}
			}
		}
	}))
	r.SetIDLister(PaneID, l.ids(func(st *core.State, add func(string)) {
		eachNode(st, func(n *core.Node) {
			if n.IsPane() {
				add(n.ID)
			}
		})
	}))
	r.SetIDLister(PaneOrSplitID, l.ids(func(st *core.State, add func(string)) {
		eachNode(st, func(n *core.Node) { add(n.ID) })
	}))
	r.SetIDLister(BesideID, l.ids(func(st *core.State, add func(string)) {
		eachNode(st, func(n *core.Node) {
			if n.IsPane() {
				add(n.ID)
			}
			for _, tb := range n.Tabs {
				add(tb.ID)
				if tb.Kind == "thread" && tb.Thread != "" {
					add(tb.Thread)
				}
			}
		})
	}))
	r.SetIDLister(DraftID, l.ids(func(st *core.State, add func(string)) {
		for _, sp := range st.Spaces {
			for _, d := range sp.Drafts {
				add(d.ID)
			}
		}
	}))
	r.SetRefResolver(SpaceID, l.resolveSpace)
	var errs []error
	for _, c := range slices.Concat([]Command{l.getCommand(), l.windowCommand(d.Whole)}, l.spaceCommands(), l.paneCommands(), l.tabCommands(), l.threadCommands(), l.composerCommands(), []Command{l.threadInfoCommand(), l.paneCollapseCommand()}) {
		errs = append(errs, r.Register(c))
	}
	return errors.Join(errs...)
}

// getCommand is layout.get.
func (l layout) getCommand() Command {
	return Command{
		Name: "layout.get", Title: "Show Layout", Category: layoutCategory,
		JSON: reflect.TypeFor[pageapi.Layout](),
		Description: "Print the layout: each space, its pane tree as an indented outline with split, pane and tab ids, " +
			"each tab's kind and thread, the active tab of each pane (*) and the focused pane. With --thread, only that " +
			"thread's tab and its linked tabs, and where they are. --json prints the whole layout.",
		Args: []ArgSpec{
			spaceArg("Only this space"),
			{Name: "thread", Type: String, ID: ThreadID, Description: "Only this thread's tab and its linked tabs" + IDHelp},
		},
		ReadOnly: true, NoPalette: true, NoKeybinding: true,
		Run: l.show,
	}
}

func tabSummary(space string, p *core.Node, tb *core.Tab) pageapi.LayoutTab {
	out := pageapi.LayoutTab{ID: tb.ID, SpaceID: space, PaneID: p.ID, Kind: tb.Kind, ThreadID: tb.Thread, Title: tb.Title, Name: tb.Name, Active: p.Active == tb.ID, Preview: tb.Preview}
	if tb.Kind == "terminal" {
		out.TerminalID = tb.Params[core.TerminalParam]
	}
	if tb.Kind == "compose" {
		out.DraftID = tb.Params[core.DraftParam]
	}
	return out
}

// layoutNode is n as LayoutNode, nil for none.
func layoutNode(space string, n *core.Node) *pageapi.LayoutNode {
	if n == nil {
		return nil
	}
	out := &pageapi.LayoutNode{ID: n.ID, Kind: pageapi.LayoutNodeKind(n.T), Sizes: []float64{}, Children: []pageapi.LayoutNode{}, Tabs: []pageapi.LayoutTab{}}
	if !n.IsPane() {
		out.Direction = "row"
		if n.Dir == core.Col {
			out.Direction = "column"
		}
		out.Sizes = append(out.Sizes, n.Sizes...)
		for _, k := range n.Kids {
			if c := layoutNode(space, k); c != nil {
				out.Children = append(out.Children, *c)
			}
		}
		return out
	}
	out.Collapsed = n.Collapsed
	for _, tb := range n.Tabs {
		out.Tabs = append(out.Tabs, tabSummary(space, n, tb))
	}
	return out
}

func (l layout) show(ctx context.Context, uctx Context, a Args) (Result, error) {
	snap, err := l.state()
	if err != nil {
		return Result{}, err
	}
	st := layoutFor(uctx, snap.State) // command_lines.go
	vp := l.store.Viewport()
	view := pageapi.Layout{Revision: int(snap.Rev), Width: vp.Width, Height: vp.Height, CurrentSpaceID: st.CurrentSpace, DefaultSpaceID: st.DefaultSpace,
		Spaces: []pageapi.LayoutSpace{}, Threads: []pageapi.LayoutThread{}}
	only, thread := a.String("space"), a.String("thread")
	var spaces []*core.Space
	for _, sp := range st.Spaces {
		if only != "" && sp.ID != only {
			continue
		}
		if thread != "" {
			sp = withTabsOf(sp, thread)
		}
		if thread == "" || slices.ContainsFunc(core.Panes(sp.Root), func(p *core.Node) bool { return len(p.Tabs) > 0 }) {
			spaces = append(spaces, sp)
			space := pageapi.LayoutSpace{ID: sp.ID, Name: sp.Name, Root: layoutNode(sp.ID, sp.Root), FocusedPaneID: sp.Focus, Drafts: []pageapi.LayoutDraft{}}
			for _, d := range sp.Drafts {
				space.Drafts = append(space.Drafts, pageapi.LayoutDraft{ID: d.ID, Label: d.Label})
			}
			view.Spaces = append(view.Spaces, space)
		}
	}
	threads := maps.Collect(func(yield func(string, *core.ThreadState) bool) {
		for id, ts := range st.Threads {
			if (only == "" || ts.Space == only) && (thread == "" || id == thread) && !yield(id, ts) {
				return
			}
		}
	})
	for _, id := range slices.Sorted(maps.Keys(threads)) {
		ts := threads[id]
		view.Threads = append(view.Threads, pageapi.LayoutThread{ID: id, SpaceID: ts.Space, QuickOpen: ts.Quick != nil && ts.Quick.Open, Snoozed: ts.Snoozed})
	}
	names := l.threadNames(ctx)
	var b strings.Builder
	fmt.Fprintf(&b, "rev %d, laid out in %gx%g\n", snap.Rev, vp.Width, vp.Height)
	if len(snap.Newer) > 0 {
		fmt.Fprintf(&b, "a newer build wrote the stored layout (%s): this is what this build understands of it, and no change is saved\n", strings.Join(snap.Newer, "; "))
	}
	for _, sp := range spaces {
		fmt.Fprintf(&b, "space %s %q", sp.ID, sp.Name)
		if sp.ID == st.CurrentSpace {
			b.WriteString(" (current)")
		}
		if sp.ID == st.DefaultSpace {
			b.WriteString(" (default: threads with no space live here)")
		}
		b.WriteString("\n")
		if sp.Root == nil {
			b.WriteString("  (no panes)\n")
		}
		writeNode(&b, sp, sp.Root, 1, names)
	}
	if thread != "" && len(spaces) == 0 {
		fmt.Fprintf(&b, "thread %s has no tab open\n", thread)
	}
	writeThreads(&b, threads, st.DefaultSpace, names)
	return Result{Message: strings.TrimRight(b.String(), "\n"), JSON: view}, nil
}

// withTabsOf is sp with only the tabs of thread in its panes: its own and its linked ones.
func withTabsOf(sp *core.Space, thread string) *core.Space {
	var only func(n *core.Node) *core.Node
	only = func(n *core.Node) *core.Node {
		if n == nil {
			return nil
		}
		out := *n
		out.Kids = make([]*core.Node, len(n.Kids))
		for i, k := range n.Kids {
			out.Kids[i] = only(k)
		}
		out.Tabs = slices.DeleteFunc(slices.Clone(n.Tabs), func(tb *core.Tab) bool { return tb.Thread != thread })
		return &out
	}
	out := *sp
	out.Root = only(sp.Root)
	return &out
}

// writeNode writes n and what is under it, indented by depth.
func writeNode(b *strings.Builder, sp *core.Space, n *core.Node, depth int, names map[string]string) {
	if n == nil {
		return
	}
	pad := strings.Repeat("  ", depth)
	if !n.IsPane() {
		sizes := make([]string, len(n.Sizes))
		for i, s := range n.Sizes {
			sizes[i] = fmt.Sprintf("%.2f", s)
		}
		fmt.Fprintf(b, "%s%s %s [%s]\n", pad, n.Dir, n.ID, strings.Join(sizes, " "))
		for _, k := range n.Kids {
			writeNode(b, sp, k, depth+1, names)
		}
		return
	}
	fmt.Fprintf(b, "%spane %s", pad, n.ID)
	if n.Collapsed {
		b.WriteString(" (collapsed)")
	}
	if n.ID == sp.Focus {
		b.WriteString(" (focused)")
	}
	b.WriteString("\n")
	for _, tb := range n.Tabs {
		mark := " "
		if tb.ID == n.Active {
			mark = "*"
		}
		fmt.Fprintf(b, "%s  %s %s %s\n", pad, mark, tb.ID, tabWords(tb, names))
	}
}

// tabWords describe a tab: its kind, its thread, and its title or manual name.
func tabWords(tb *core.Tab, names map[string]string) string {
	w := tb.Kind
	if tb.Thread != "" {
		rel := " of "
		if tb.Kind == "thread" {
			rel = " "
		}
		w += rel + tb.Thread
		if n := names[tb.Thread]; n != "" {
			w += fmt.Sprintf(" %q", n)
		}
	}
	if id := tb.Params[core.TerminalParam]; tb.Kind == "terminal" && id != "" {
		w += " terminal " + id
	}
	switch {
	case tb.Name != "":
		w += fmt.Sprintf(" named %q", tb.Name)
	case tb.Title != "":
		w += fmt.Sprintf(" %q", tb.Title)
	}
	if tb.Preview {
		w += " (preview)"
	}
	return w
}

// threadNames are the names of the threads the daemon knows, by id; empty when it cannot
// list them (the outline then shows ids alone).
func (l layout) threadNames(ctx context.Context) map[string]string {
	if l.thread == nil {
		return nil
	}
	res, err := l.thread.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}}))
	if err != nil {
		return nil
	}
	out := map[string]string{}
	for _, t := range res.Msg.GetThreads() {
		out[t.GetId()] = t.GetName()
	}
	return out
}
