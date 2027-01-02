package command

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/shot"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// GetSurfaceParams is what Plugin.GetSurface takes.
type GetSurfaceParams struct {
	Ref *v1.SurfaceRef
	// How long to wait for the first view (0: 10 s).
	WaitMS int
	// After the first view, wait until no new view has arrived for this long and return
	// the last one (0: return the first; at most 30 s, and the whole settle at most 30 s).
	SettleMS int
}

// GetSurfaceResult is what Plugin.GetSurface gives.
type GetSurfaceResult struct {
	State *v1.SurfaceState
	// Unset when no view arrived in time.
	View *v1.SurfaceView
}

// PluginSurfaceBackend is what plugin.check, plugin.act and plugin.open need of internal/api's Plugin.
type PluginSurfaceBackend interface {
	GetSurface(context.Context, GetSurfaceParams) (*GetSurfaceResult, error)
	Act(context.Context, *connect.Request[v1.SurfaceActRequest]) (*connect.Response[v1.SurfaceActResponse], error)
}

// UiContextToProto is c as the wire's UiContext.
func UiContextToProto(c Context) *v1.UiContext {
	return &v1.UiContext{
		ActiveTerminalId: c.ActiveTerminalID, ActiveThreadId: c.ActiveThreadID, ActiveProjectId: c.ActiveProjectID,
		ActiveWorktreePath: c.ActiveWorktreePath, ActiveView: c.ActiveView, ActiveWorkspaceId: c.ActiveWorkspaceID,
		ActivePullRequest: c.ActivePullRequest, Origin: c.Origin,
	}
}

// surfaceArgs are the args naming a surface instance: plugin, view, and the
// context its scope reads (thread, project or workspace; --context-* work too).
func surfaceArgs() []ArgSpec {
	return []ArgSpec{
		{Name: "plugin", Type: String, Required: true, Positional: true, Description: "Plugin name (code-foundry plugin list)"},
		{Name: "view", Type: String, Required: true, Positional: true, Description: "The view's id (code-foundry plugin list shows them)"},
		{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "Thread a thread or pr scoped view is for" + IDHelp},
		{Name: "repo", Type: String, Description: "Repository owner/name for a pr view (with --number)"},
		{Name: "number", Type: Int, Description: "Pull request number for --repo"},
		{Name: "item", Type: String, Description: "Stable id for an item view"},
		{Name: "file", Type: Path, Description: "File for a file view (with --thread as the thread of its tab)"},
		{Name: "worktree", Type: Path, Description: "Checkout for a worktree view, as the app's Diff tab gives it (with --thread as the thread of its tab)"},
		{Name: "project", Type: String, Context: ContextProject, Description: "Project a project scoped view is for"},
		{Name: "workspace", Type: String, Context: ContextWorkspace, Description: "Workspace a workspace scoped view is for: its id"},
	}
}

// Explicit targets are independent of the caller's current selection.
// Only a deliberate --thread can link the tab to a thread.
func surfaceRef(uctx Context, a Args) (*v1.SurfaceRef, error) {
	ref := &v1.SurfaceRef{Plugin: a.String("plugin"), Surface: a.String("view"), Context: UiContextToProto(uctx)}
	var given []string // the kinds of target
	for _, name := range []string{"file", "worktree", "item", "repo", "number"} {
		if a.Blank(name) {
			return nil, InvalidArg(name, "expected a non-empty target")
		}
		if a.Has(name) && (name != "number" || !a.Has("repo")) {
			given = append(given, name)
		}
	}
	if len(given) == 0 {
		return ref, nil
	}
	if len(given) > 1 {
		return nil, InvalidArg(given[0], "choose one of --file, --worktree, --item, or --repo and --number")
	}
	for _, name := range []string{"project", "workspace"} {
		if a.Given(name) {
			return nil, InvalidArg(name, "cannot combine a %s with an item, file, worktree or pull request", name)
		}
	}
	ref.Context = &v1.UiContext{Origin: uctx.Origin}
	if a.Given("thread") {
		ref.Context.ActiveThreadId = uctx.ActiveThreadID
	}
	switch kind := given[0]; kind {
	case "file", "worktree":
		ref.Target = kind + ":" + a.Path(kind)
	case "item":
		ref.Target = "item:" + a.String("item")
	default:
		if a.String("repo") == "" || a.Int("number") < 1 || a.Int("number") > 1<<31-1 {
			return nil, InvalidArg("number", "supply --repo owner/name and a positive --number")
		}
		ref.Target = fmt.Sprintf("pr:%s#%d", a.String("repo"), a.Int("number"))
	}
	return ref, nil
}

// PluginTabBackend opens a validated plugin target in the daemon layout.
type PluginTabBackend interface {
	// OpenPluginTab opens ref's tab where at says.
	OpenPluginTab(ctx context.Context, ref *v1.SurfaceRef, at PluginPlacement) (Result, error)
}

// PluginPlacement is where plugin.open puts a tab: as placeArgs say it (the zero place lets the
// placement rules say), whether it takes the user's focus, and the thread that asked
// (Context.AskingThread).
type PluginPlacement struct {
	Pane  string
	Index *int
	Edge  core.Edge
	Size  float64
	Focus bool
	// Keyboard: with Focus, the windows move the keyboard there too (takesKeyboard).
	Keyboard bool
	By       string
}

func pluginOpen(b PluginSurfaceBackend, lay layoutstore.Store) Command {
	return Command{
		Name: "plugin.open", JSON: reflect.TypeFor[pageapi.NavigationResult](), Title: "Open Plugin Tab", Category: "Plugin", NoPalette: true, NoKeybinding: true,
		Description: "Open or find a plugin's view in a tab. Address a pull request with --repo and --number, or a plugin item with --item. Link it with --thread if desired.",
		Args:        append(pluginOpenArgs(), placeArgsNotForPages()...),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			backend, ok := b.(PluginTabBackend)
			if !ok {
				return Result{}, Failed(errors.New("plugin navigation is unavailable"))
			}
			ref, err := surfaceRef(c, a)
			if err != nil {
				return Result{}, err
			}
			var st *core.State
			if lay != nil {
				st = lay.Snapshot().State
			} else if a.Has("beside") {
				return Result{}, errNoLayout
			}
			p, err := layout{}.place(st, a, "")
			if err != nil {
				return Result{}, err
			}
			res, err := backend.OpenPluginTab(ctx, ref, PluginPlacement{Pane: p.Pane, Index: p.Index, Edge: p.Edge, Size: p.Size,
				Focus: wantsFocus(c, a), Keyboard: takesKeyboard(c, wantsFocus(c, a)), By: c.AskingThread()})
			if tab, ok := res.JSON.(PluginTab); ok {
				// What a page's plugin.open gives: the message has the tab's ids.
				res = navigated(res, tab.Existing, tab.Focused, tab.Tab, tab.Revision)
			}
			return res, err
		},
	}
}

// pluginOpenArgs are plugin.open's own: surfaceArgs but a file, worktree or project view's. A
// page's tab is for the thread that the page is in or acts for, so it names none. An HTML page
// names the plugin; a plugin's page opens a view of its own and leaves it out.
func pluginOpenArgs() []ArgSpec {
	args := slices.DeleteFunc(surfaceArgs(), func(a ArgSpec) bool {
		return slices.Contains([]string{"project", "workspace", "file", "worktree"}, a.Name)
	})
	for i, a := range args {
		if a.Name == "thread" {
			args[i] = notForPages(a)
		}
	}
	return args
}

// settleArg is plugin.check's and plugin.act's --settle.
func settleArg(def, what string) ArgSpec {
	return withDefault(ArgSpec{Name: "settle", Type: String,
		Description: "Wait until no new view has come for this long (a Go duration: 2s, 500ms; at most 30s) " + what}, def)
}

// maxSettle bounds --settle (the daemon caps it too).
const maxSettle = 30 * time.Second

// settleOf parses --settle, clamped to maxSettle.
func settleOf(a Args) (time.Duration, error) {
	s := a.String("settle")
	if s == "" {
		return 0, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil || d < 0 {
		return 0, InvalidArg("settle", "%q is not a duration (2s, 500ms)", s)
	}
	return min(d, maxSettle), nil
}

// RegisterPluginSurface registers plugin.open, and plugin.check and plugin.act: a plugin's view
// without the GUI, for debugging and for agents.
func RegisterPluginSurface(r *Registry, b PluginSurfaceBackend, lay layoutstore.Store) error {
	return r.RegisterAll(needs(b,
		pluginOpen(b, lay),
		Command{
			Name:      "plugin.check",
			JSON:      pluginSurfaceJSON,
			NoPalette: true,
			Title:     "Check Plugin View",
			Description: "Open a plugin's view for a context (a thread for a thread scoped one: --context-thread) as the " +
				"tab would, wait for its view, and print what its page is given: the model, the actions and the requests " +
				"(code-foundry plugin act). It returns at the first view; --settle 2s waits until no new view has " +
				"come for 2 s (a view that shows \"Loading\" first). --watch keeps printing new views and toasts " +
				"(CLI). --shot out.png then writes a PNG of the view as the open app draws it (CLI).",
			Category:     "Plugin",
			NoKeybinding: true,
			Args: append(surfaceArgs(), settleArg("", "before printing"),
				ArgSpec{Name: "model", Type: Bool, Description: "Inspect a custom page's model and available operations without rendering HTML"},
				ArgSpec{Name: "read", Type: String, Description: "Run a read listed by --model, such as thread.list"},
				pageArgsArg, pageVersionArg,
				ArgSpec{Name: "select", Type: String, Repeatable: true, Description: "With --read: " + selectDescription},
				ArgSpec{Name: "watch", Type: Bool, Description: "CLI: keep printing updates until interrupted (text, so not with --json)"},
				ArgSpec{Name: "design", Type: Path, Description: "CLI: write four PNGs and report.json to a new directory. Checks light and dark at 320 and 840 CSS pixels wide with the app open"},
				ArgSpec{Name: "shot", Type: Path, Description: "CLI: after the view, write a PNG of the view as the app draws it to this file (the app must be open)"},
				withDefault(ArgSpec{Name: "width", Type: Int, Description: fmt.Sprintf("--shot's viewport width in CSS pixels (%d to %d)", shot.MinWidth, shot.MaxWidth)}, strconv.Itoa(shot.DefaultWidth)),
				withDefault(ArgSpec{Name: "height", Type: Int, Description: fmt.Sprintf("--shot's viewport height in CSS pixels (%d to %d); a taller view is cut off", shot.MinHeight, shot.MaxHeight)}, strconv.Itoa(shot.DefaultHeight)),
			),
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				settle, err := settleOf(a)
				if err != nil {
					return Result{}, err
				}
				if a.Has("design") && (a.Has("shot") || a.Bool("watch") || a.Given("width") || a.Given("height")) {
					return Result{}, InvalidArg("design", "run --design separately from --shot, --width, --height and --watch")
				}
				if err := shotSizeOK(a); err != nil {
					return Result{}, err
				}
				if a.Bool("model") || a.Has("read") || a.Has("args") || a.Has("version") || a.Has("select") {
					return pluginPage(ctx, b, uctx, a, settle)
				}
				ref, err := surfaceRef(uctx, a)
				if err != nil {
					return Result{}, err
				}
				res, err := b.GetSurface(ctx, GetSurfaceParams{Ref: ref, SettleMS: int(settle.Milliseconds())})
				if err != nil {
					return Result{}, err
				}
				if a.Bool("watch") {
					// The CLI streams PageService.Open itself.
					return Result{JSON: SurfaceOf(res, true)}, nil
				}
				return Result{Message: FormatSurface(res), JSON: SurfaceOf(res, true)}, nil
			},
		},
		Command{
			Name:      "plugin.act",
			JSON:      pluginSurfaceJSON,
			NoPalette: true,
			Title:     "Act on Plugin View",
			Description: "Run one of the actions of a plugin view's page, as a click in the page would. Name it by its " +
				"key (code-foundry plugin check lists them). It goes to the plugin, whose error is the command's. Then it prints " +
				"the view once no new one has come for --settle (default 500ms); --quiet prints only what happened.",
			Category:     "Plugin",
			NoKeybinding: true,
			Args: append(surfaceArgs(),
				ArgSpec{Name: "action", Type: String, Positional: true, Description: "The action's name"},
				ArgSpec{Name: "request", Type: String, Description: "Send --args to a request listed by the current page of a plugin with a backend and print its JSON reply"},
				ArgSpec{Name: "invoke", Type: String, Description: "Run one of the actions of the app listed as commands by plugin check --model and print its result. A question it has goes to the app's window, unless --yes answers it."},
				pageArgsArg, pageVersionArg,
				ArgSpec{Name: "asked", Type: String, Internal: ForQuestion, Description: "What the user said yes to: a call that is no longer that runs nothing"},
				ArgSpec{Name: "instance", Type: String, Internal: ForWindow, Description: "The open instance whose page the window shows: the action goes to it as it is, with --version, and the call returns once the plugin has answered"},
				settleArg("500ms", "before printing the view"),
				ArgSpec{Name: "quiet", Type: Bool, Description: "Print only what happened, not the view after it"},
			),
			// The confirmation is that of the operation named by --invoke (it comes back from
			// Run); listing plugin.act as confirming gives the CLI its --yes to pass on.
			Confirm:      "Run {invoke}?",
			ConfirmLabel: "Run",
			ConfirmIf:    func(context.Context, Context, Args) bool { return false },
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if a.Has("instance") {
					return actOnInstance(ctx, b, uctx, a)
				}
				if a.Has("invoke") || a.Has("request") || a.Has("args") {
					if _, err := settleOf(a); err != nil {
						return Result{}, err
					}
					return pluginPage(ctx, b, uctx, a, 0)
				}
				return pluginAct(ctx, b, uctx, a)
			},
		},
	)...)
}

// actOnInstance is a click in a page that the window shows: the instance is open, the user
// clicked, and the window shows the views that follow, so nothing opens, asks or settles. The
// context is the panel's, so that the plugin learns which thread a click came from.
func actOnInstance(ctx context.Context, b PluginSurfaceBackend, uctx Context, a Args) (Result, error) {
	key := a.String("action")
	if key == "" {
		return Result{}, InvalidArg("action", "name the action")
	}
	res, err := b.Act(ctx, connect.NewRequest(&v1.SurfaceActRequest{
		Instance: a.String("instance"), Version: uint64(max(a.Int("version"), 0)), Action: key, Context: UiContextToProto(uctx),
	}))
	if err != nil {
		return Result{}, err
	}
	return Result{Message: fmt.Sprintf("acted on %s (view version %d)", key, res.Msg.GetVersion()),
		JSON: PluginSurface{Instance: a.String("instance"), Phase: "live", PageErrors: []SurfacePageError{}, Version: res.Msg.GetVersion(), Acted: key}}, nil
}

// shotSizeOK refuses a --width or --height out of bounds (both have defaults) before
// anything opens, so the CLI's ShotSurface call after the view never fails on it.
func shotSizeOK(a Args) error {
	for _, side := range []struct {
		name   string
		lo, hi int
	}{{"width", shot.MinWidth, shot.MaxWidth}, {"height", shot.MinHeight, shot.MaxHeight}} {
		if v := a.Int(side.name); v < side.lo || v > side.hi {
			return InvalidArg(side.name, "--%s %d is out of bounds (%d to %d)", side.name, v, side.lo, side.hi)
		}
	}
	return nil
}

// actAsked names one thing plugin.act can do. The question about it and the yes to that are
// compared by this.
func actAsked(parts ...any) string {
	js, err := json.Marshal(parts)
	if err != nil {
		return ""
	}
	return ConfirmDigest(string(js))
}

// agreedTo reports whether a call brings the user's yes to asked. An unnamed caller brings the
// answer back itself, and the page can change under the question, so a yes that names no
// question was to something else, and the command asks. One that names another question is
// refused before anything runs.
func agreedTo(ctx context.Context, uctx Context, a Args, asked string) (bool, error) {
	if !uctx.Unnamed() {
		return true, nil
	}
	if !answerIn(ctx).answered() || a.String("asked") == "" {
		return false, nil
	}
	if a.String("asked") != asked {
		return false, Failed(errors.New("plugin.act: this is not what the user agreed to; nothing ran"))
	}
	return true, nil
}

// pluginAct is plugin.act: an action of the page goes to the plugin (PluginService.Act).
func pluginAct(ctx context.Context, b PluginSurfaceBackend, uctx Context, a Args) (Result, error) {
	key := a.String("action")
	if key == "" {
		return Result{}, InvalidArg("action", "name the action")
	}
	settle, err := settleOf(a)
	if err != nil {
		return Result{}, err
	}
	ref, err := surfaceRef(uctx, a)
	if err != nil {
		return Result{}, err
	}
	// Open the instance (it stays open for the grace) and act on the view it has.
	got, err := b.GetSurface(ctx, GetSurfaceParams{Ref: ref})
	if err != nil {
		return Result{}, err
	}
	view := got.View
	if view == nil {
		return Result{}, fmt.Errorf("%s %s sent no view yet (%s)", a.String("plugin"), a.String("view"), surfaceStateWords(got.State))
	}
	req := &v1.SurfaceActRequest{Ref: ref, Instance: view.GetInstance(), Version: cmp.Or(uint64(max(a.Int("version"), 0)), view.GetVersion()),
		Action: key, Context: ref.Context}
	// An action runs the plugin's own code, so an unnamed caller is asked about the action
	// itself. The question pins the view it saw, so that is the version a yes comes back with.
	asked := func(version uint64) string {
		return actAsked(a.String("plugin"), a.String("view"), version, key)
	}
	agreed, err := agreedTo(ctx, uctx, a, asked(req.GetVersion()))
	if err != nil {
		return Result{}, err
	}
	if !agreed {
		return Result{}, &ConfirmError{Command: "plugin.act", Title: "Act on Plugin View", Label: "Allow",
			Message: fmt.Sprintf("Press %q on the %q view of plugin %q?", key, a.String("view"), a.String("plugin")),
			Bind:    map[string]string{"version": strconv.FormatUint(view.GetVersion(), 10), "asked": asked(view.GetVersion())}}
	}
	res, err := b.Act(ctx, connect.NewRequest(req))
	if err != nil {
		return Result{}, err
	}
	// The view acted on, until the one after it is read.
	out := SurfaceOf(got, false)
	out.Version, out.Acted = res.Msg.GetVersion(), key
	msg := fmt.Sprintf("acted on %s (view version %d)", key, res.Msg.GetVersion())
	if a.Bool("quiet") {
		return Result{Message: msg, JSON: out}, nil
	}
	after, err := b.GetSurface(ctx, GetSurfaceParams{
		Ref: &v1.SurfaceRef{Instance: req.GetInstance()}, SettleMS: int(settle.Milliseconds()),
	})
	if err != nil {
		return Result{Message: msg + "\n(the view after it: " + err.Error() + ")", JSON: out}, nil
	}
	out = SurfaceOf(after, true)
	out.Acted = key
	return Result{Message: msg + "\n" + FormatSurface(after), JSON: out}, nil
}

// surfaceStateWords is a surface's state in words.
func surfaceStateWords(s *v1.SurfaceState) string {
	w := strings.ReplaceAll(strings.ToLower(strings.TrimPrefix(s.GetPhase().String(), "SURFACE_PHASE_")), "_", " ")
	if s.GetMessage() != "" {
		w += ": " + s.GetMessage()
	}
	return w
}

// pageErrorLines says what the page that the app shows did not catch, a line each.
func pageErrorLines(s *v1.SurfaceState) []string {
	var out []string
	for _, e := range s.GetPageErrors() {
		line := "page error in the app: " + e.GetMessage()
		if e.GetFailed() {
			line = "the page failed in the app: " + e.GetMessage()
		}
		if e.GetCount() > 1 {
			line += fmt.Sprintf(" (%d times)", e.GetCount())
		}
		out = append(out, line)
	}
	return out
}

// FormatSurface is plugin.check's output: the instance, its state, what its page did not
// catch, and what the page is given (indented JSON).
func FormatSurface(res *GetSurfaceResult) string {
	var sb strings.Builder
	st := res.State
	fmt.Fprintf(&sb, "instance %s: %s\n", st.GetInstance(), surfaceStateWords(st))
	for _, e := range pageErrorLines(st) {
		sb.WriteString(e + "\n")
	}
	v := res.View
	if v == nil {
		sb.WriteString("(no view yet)")
		return sb.String()
	}
	fmt.Fprintf(&sb, "view version %d:\n", v.GetVersion())
	var buf bytes.Buffer
	if json.Indent(&buf, []byte(v.GetPageJson()), "", "  ") == nil {
		sb.Write(buf.Bytes())
	} else {
		sb.WriteString(v.GetPageJson())
	}
	return strings.TrimRight(sb.String(), "\n")
}

// FormatSurfaceUpdate is one update of a plugin's view as plugin.check --watch prints it;
// "" for none, such as the stream's heartbeat.
func FormatSurfaceUpdate(u *v1.SurfaceUpdate) string {
	switch {
	case u.GetState() != nil:
		return strings.Join(append([]string{"state: " + surfaceStateWords(u.GetState())}, pageErrorLines(u.GetState())...), "\n")
	case u.GetView() != nil:
		v := u.GetView()
		return fmt.Sprintf("view version %d: %s", v.GetVersion(), v.GetPageJson())
	case u.GetToast() != nil:
		if d := u.GetToast().GetDescription(); d != "" {
			return fmt.Sprintf("toast %s: %s — %s", u.GetToast().GetLevel(), u.GetToast().GetText(), d)
		}
		return fmt.Sprintf("toast %s: %s", u.GetToast().GetLevel(), u.GetToast().GetText())
	}
	return ""
}
