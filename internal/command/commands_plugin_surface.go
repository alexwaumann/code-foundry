package command

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/structpb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/shot"
)

// PluginSurfaceBackend is the slice of PluginService plugin.surface and plugin.act
// need, in generated Connect signatures (see TerminalBackend).
type PluginSurfaceBackend interface {
	GetSurface(context.Context, *connect.Request[v1.GetSurfaceRequest]) (*connect.Response[v1.GetSurfaceResponse], error)
	Act(context.Context, *connect.Request[v1.SurfaceActRequest]) (*connect.Response[v1.SurfaceActResponse], error)
}

var (
	_ PluginSurfaceBackend = codefoundryv1connect.PluginServiceHandler(nil)
	_ PluginSurfaceBackend = codefoundryv1connect.PluginServiceClient(nil)
)

// UiContextToProto is c as the wire's UiContext.
func UiContextToProto(c Context) *v1.UiContext {
	return &v1.UiContext{
		ActiveTerminalId: c.ActiveTerminalID, ActiveThreadId: c.ActiveThreadID, ActiveProjectId: c.ActiveProjectID,
		ActiveWorktreePath: c.ActiveWorktreePath, ActiveView: c.ActiveView, ActiveWorkspaceId: c.ActiveWorkspaceID,
		Origin: c.Origin,
	}
}

// surfaceArgs are the args naming a surface instance: plugin, surface, and the
// context its scope reads (thread or project; --context-* work too).
func surfaceArgs() []ArgSpec {
	return []ArgSpec{
		{Name: "name", Type: String, Required: true, Positional: true, Description: "Plugin name (code-foundry plugin list)"},
		{Name: "surface", Type: String, Required: true, Positional: true, Description: "Surface id (code-foundry plugin list shows them)"},
		{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "Thread a thread or pr scoped surface is for" + IDHelp},
		{Name: "repo", Type: String, Description: "Repository owner/name for a pr surface (with --number)"},
		{Name: "number", Type: Int, Description: "Pull request number for --repo"},
		{Name: "item", Type: String, Description: "Stable id for an item surface"},
		{Name: "file", Type: Path, Description: "File for a file surface (with --thread as the thread of its tab)"},
		{Name: "worktree", Type: Path, Description: "Checkout for a worktree surface, as the app's Diff tab gives it (with --thread as the thread of its tab)"},
		{Name: "project", Type: String, Context: ContextProject, Description: "Project a project scoped surface is for"},
	}
}

// Explicit targets are independent of the caller's current selection.
// Only a deliberate --thread can link the tab to a thread.
func surfaceRef(uctx Context, a Args) (*v1.SurfaceRef, error) {
	ref := &v1.SurfaceRef{Plugin: a.String("name"), Surface: a.String("surface"), Context: UiContextToProto(uctx)}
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
	if a.Given("project") {
		return nil, InvalidArg("project", "cannot combine a project with an item, file, worktree or pull request")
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
	// OpenPluginTab opens ref's tab in pane ("" places it), for the thread by when one asked
	// (Context.AskingThread).
	OpenPluginTab(ctx context.Context, ref *v1.SurfaceRef, pane string, focus bool, by string) (Result, error)
}

func pluginOpen(b PluginSurfaceBackend) Command {
	return Command{
		Name: "plugin.open", Title: "Open Plugin Tab", Category: "Plugin", NoPalette: true, NoKeybinding: true,
		Description: "Open or find a plugin tab. Address a pull request with --repo and --number, or a plugin item with --item. Link it with --thread if desired.",
		Args: append(slices.DeleteFunc(surfaceArgs(), func(a ArgSpec) bool { return slices.Contains([]string{"project", "file", "worktree"}, a.Name) }),
			ArgSpec{Name: "pane", Type: String, ID: PaneID, Description: "Place a new tab in this pane" + IDHelp},
			ArgSpec{Name: "focus", Type: Bool, Description: "Take focus when the user asks to see the tab"}),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			backend, ok := b.(PluginTabBackend)
			if !ok {
				return Result{}, Failed(errors.New("plugin navigation is unavailable"))
			}
			ref, err := surfaceRef(c, a)
			if err != nil {
				return Result{}, err
			}
			focus := c.FromUser()
			if a.Given("focus") {
				focus = a.Bool("focus")
			}
			return backend.OpenPluginTab(ctx, ref, a.String("pane"), focus, c.AskingThread())
		},
	}
}

// settleArg is plugin.surface's and plugin.act's --settle.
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

// RegisterPluginSurface registers plugin.surface and plugin.act: a plugin surface
// without the GUI, for debugging and for agents. plugin.act presses a command button
// through r, as the GUI does.
func RegisterPluginSurface(r *Registry, b PluginSurfaceBackend) error {
	return r.RegisterAll(
		pluginOpen(b),
		Command{
			Name:      "plugin.surface",
			NoPalette: true,
			Title:     "Show Plugin Surface View",
			Description: "Open a plugin surface for a context (a thread for a thread scoped one: --context-thread) as the " +
				"tab would, wait for its view, and print the view's JSON and the elements that act " +
				"(code-foundry plugin act). It returns at the first view; --settle 2s waits until no new view has " +
				"come for 2 s (a surface that shows \"Loading\" first). --watch keeps printing new views, log appends " +
				"and toasts (CLI). --shot out.png then writes a PNG of the surface as the open app draws it (CLI).",
			Category:     "Plugin",
			NoKeybinding: true,
			Args: append(surfaceArgs(), settleArg("", "before printing"),
				ArgSpec{Name: "model", Type: Bool, Description: "Inspect a custom page's model and available operations without rendering HTML"},
				ArgSpec{Name: "read", Type: String, Description: "Run a read listed by --model, such as thread.list"},
				ArgSpec{Name: "snapshot", Type: String, Description: "Read all initial events for one source listed by --model, such as threads"},
				pageArgsArg, pageVersionArg,
				ArgSpec{Name: "select", Type: String, Repeatable: true, Description: "With --read: " + selectDescription},
				ArgSpec{Name: "watch", Type: Bool, Description: "CLI: keep printing updates until interrupted"},
				ArgSpec{Name: "design", Type: Path, Description: "CLI: write four PNGs and report.json to a new directory. Checks light and dark at 320 and 840 CSS pixels wide with the app open"},
				ArgSpec{Name: "shot", Type: Path, Description: "CLI: after the view, write a PNG of the surface as the app draws it to this file (the app must be open)"},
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
				if a.Bool("model") || a.Has("read") || a.Has("snapshot") || a.Has("args") || a.Has("version") || a.Has("select") {
					return pluginPage(ctx, b, uctx, a, settle)
				}
				ref, err := surfaceRef(uctx, a)
				if err != nil {
					return Result{}, err
				}
				res, err := b.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: ref, SettleMs: int32(settle.Milliseconds())}))
				if err != nil {
					return Result{}, err
				}
				if a.Bool("watch") {
					// The CLI streams PluginService.WatchSurface itself.
					return Result{JSON: res.Msg}, nil
				}
				return Result{Message: FormatSurface(res.Msg), JSON: res.Msg}, nil
			},
		},
		Command{
			Name:      "plugin.act",
			NoPalette: true,
			Title:     "Act on Plugin Surface",
			Description: "Act on an element of a plugin surface's current view as a click would: a button, row, chip, tab, a " +
				"field's change, or a form's submit with --values '{\"field\": \"value\"}'. Name the element by its event " +
				"or command (the positional action) or --key (code-foundry plugin surface lists them). An event goes to the " +
				"plugin (its error is the command's); a command button runs its command with the surface's context, as its " +
				"tab does (a form's values become its args; a command that asks first needs --yes). Then it prints " +
				"the view once no new one has come for --settle (default 500ms); --quiet prints only what happened.",
			Category:     "Plugin",
			NoKeybinding: true,
			Args: append(surfaceArgs(),
				ArgSpec{Name: "action", Type: String, Positional: true, Description: `The element's event or command name ("tab" for a tab)`},
				ArgSpec{Name: "key", Type: String, Description: "The element's key"},
				ArgSpec{Name: "value", Type: String, Description: "A change's new value"},
				ArgSpec{Name: "values", Type: String, Description: `Form values as a JSON object, e.g. {"name":"Ada","notify":true}`},
				ArgSpec{Name: "request", Type: String, Description: "Send --args to a request listed by the current executable page and print its JSON reply"},
				ArgSpec{Name: "invoke", Type: String, Description: "Run one frontend command listed by plugin surface --model and print its result. A question it has goes to the app's window, unless --yes answers it."},
				pageArgsArg, pageVersionArg,
				ArgSpec{Name: "asked", Type: String, Description: "Set by the app's question: what the user said yes to. A call that is no longer that runs nothing"},
				settleArg("500ms", "before printing the view"),
				ArgSpec{Name: "quiet", Type: Bool, Description: "Print only what happened, not the view after it"},
			),
			// The confirmation is the pressed command's own (its ConfirmError comes back from
			// Run); listing plugin.act as confirming gives the CLI its --yes to pass on.
			Confirm:      "Run the command of {key}?",
			ConfirmLabel: "Run",
			ConfirmIf:    func(context.Context, Context, Args) bool { return false },
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if a.Has("invoke") || a.Has("request") || a.Has("args") {
					if _, err := settleOf(a); err != nil {
						return Result{}, err
					}
					return pluginPage(ctx, b, uctx, a, 0)
				}
				return pluginAct(ctx, r, b, uctx, a)
			},
		},
	)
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

// pinsYes reports whether uctx's yes counts only for what its question showed: a page's and
// an unnamed caller's. The view can change under the question, and the answer comes back
// through the caller.
func pinsYes(uctx Context) bool { return uctx.Origin == OriginPage || uctx.Unnamed() }

// pinToView binds a pinned yes (pinsYes) to what it was asked about: the re-invoke carries
// the view's version and asked, the actAsked of the question, and a yes to anything else runs
// nothing (agreedTo). A second stage (a question with args) stays as it was.
func pinToView(err error, uctx Context, version uint64, asked string) error {
	var ce *ConfirmError
	if pinsYes(uctx) && errors.As(err, &ce) && len(ce.Args) == 0 {
		ce.Command = "plugin.act"
		ce.Bind = map[string]string{"version": strconv.FormatUint(version, 10), "asked": asked}
	}
	return err
}

// actAsked names one thing plugin.act can do: a command with its args, or an event with
// its value. A pinned question and the yes to it are compared by this.
func actAsked(parts ...any) string {
	js, err := json.Marshal(parts)
	if err != nil {
		return ""
	}
	return ConfirmDigest(string(js))
}

// agreedTo is the answer that a call brings for asked. A pinned yes (pinsYes) that names no
// question was to something else, so the command asks, unless the caller said yes up front
// (Yes). One that names another question is refused before anything runs.
func agreedTo(ctx context.Context, uctx Context, a Args, asked string) (invokeOptions, error) {
	said := answerIn(ctx)
	if !said.answered() || !pinsYes(uctx) {
		return said, nil
	}
	switch a.String("asked") {
	case asked:
	case "":
		said.confirmed = false
	default:
		return invokeOptions{}, Failed(errors.New("plugin.act: this is not what the user agreed to; nothing ran"))
	}
	return said, nil
}

// actResult is plugin.act's --json: what happened, then the view after it.
type actResult struct {
	// Version is the view version an event acted on.
	Version uint64 `json:"version,omitempty"`
	// Command is the command a command button ran, with its message and JSON result.
	Command string          `json:"command,omitempty"`
	Message string          `json:"message,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	// Surface is the instance after the settle (GetSurfaceResponse), unless --quiet.
	Surface json.RawMessage `json:"surface,omitempty"`
}

// pluginAct is plugin.act: an event goes to the plugin (PluginService.Act); a command
// element runs its command through r with the panel's context, as the GUI does.
func pluginAct(ctx context.Context, r *Registry, b PluginSurfaceBackend, uctx Context, a Args) (Result, error) {
	if a.String("action") == "" && a.String("key") == "" {
		return Result{}, InvalidArg("action", "name the element: its action or --key")
	}
	settle, err := settleOf(a)
	if err != nil {
		return Result{}, err
	}
	ref, err := surfaceRef(uctx, a)
	if err != nil {
		return Result{}, err
	}
	req := &v1.SurfaceActRequest{Ref: ref, Version: uint64(max(a.Int("version"), 0)),
		Key: a.String("key"), Action: a.String("action"), Context: ref.Context}
	if a.Has("value") {
		v := a.String("value")
		req.Value = &v
	}
	var values map[string]any
	if s := a.String("values"); s != "" {
		if err := json.Unmarshal([]byte(s), &values); err != nil {
			return Result{}, InvalidArg("values", "not a JSON object: %v", err)
		}
		st, err := structpb.NewStruct(values)
		if err != nil {
			return Result{}, InvalidArg("values", "%v", err)
		}
		req.Values = st
	}
	// Open the instance (it stays open for the grace) and find the element in its view.
	got, err := b.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: req.GetRef()}))
	if err != nil {
		return Result{}, err
	}
	view := got.Msg.GetView()
	if view == nil {
		return Result{}, fmt.Errorf("%s %s sent no view yet (%s)", a.String("name"), a.String("surface"), surfaceStateWords(got.Msg.GetState()))
	}
	req.Instance = view.GetInstance()
	if req.Version == 0 {
		req.Version = view.GetVersion()
	}
	var out actResult
	var msg string
	if el := commandElement(got.Msg.GetElements(), req.GetKey(), req.GetAction()); el != nil && req.Version == view.GetVersion() {
		args := maps.Clone(el.GetArgs())
		if args == nil {
			args = map[string]string{}
		}
		if el.GetForm() != "" {
			for k, v := range values {
				args[k] = argString(v)
			}
		}
		asked := actAsked("command", a.String("name"), a.String("surface"), view.GetVersion(), el.GetKey(), el.GetAction(), args)
		agreed, err := agreedTo(ctx, uctx, a, asked)
		if err != nil {
			return Result{}, err
		}
		// The plugin chose this command; a page pressing its button stays a page, and an
		// unnamed caller stays unnamed.
		pressed := uctx
		if !pinsYes(pressed) {
			pressed.Origin = OriginPlugin
		}
		opts := []InvokeOption{agreed.passOn()}
		if el.GetYes() {
			opts = append(opts, Yes("plugin:"+a.String("name")))
		}
		res, err := r.Invoke(ctx, pressed, el.GetAction(), args, opts...)
		if err != nil {
			return Result{}, pinToView(err, pressed, view.GetVersion(), asked)
		}
		out.Command, out.Message = el.GetAction(), res.Message
		if js, err := res.EncodeJSON(); err == nil && js != "" {
			out.Result = json.RawMessage(js)
		}
		msg = fmt.Sprintf("ran %s (the command of %s)", el.GetAction(), el.GetKey())
		if res.Message != "" {
			msg += ": " + res.Message
		}
	} else {
		what := cmp.Or(req.GetKey(), req.GetAction())
		// An event runs the plugin's own code, so an unnamed caller is asked about the event
		// itself. The question pins the view it saw, so that is the version a yes comes back with.
		event := func(version uint64) string {
			return actAsked("event", a.String("name"), a.String("surface"), version, req.GetKey(), req.GetAction(), req.Value, a.String("values"))
		}
		agreed, err := agreedTo(ctx, uctx, a, event(req.GetVersion()))
		if err != nil {
			return Result{}, err
		}
		if uctx.Unnamed() && !agreed.answered() {
			return Result{}, pinToView(&ConfirmError{Command: "plugin.act", Title: "Act on Plugin Surface", Label: "Allow",
				Message: fmt.Sprintf("Press %q on the %q surface of plugin %q?", what, a.String("surface"), a.String("name"))}, uctx, view.GetVersion(), event(view.GetVersion()))
		}
		res, err := b.Act(ctx, connect.NewRequest(req))
		if err != nil {
			return Result{}, err
		}
		out.Version = res.Msg.GetVersion()
		msg = fmt.Sprintf("acted on %s (view version %d)", what, res.Msg.GetVersion())
	}
	if a.Bool("quiet") {
		return Result{Message: msg, JSON: out}, nil
	}
	after, err := b.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{
		Ref: &v1.SurfaceRef{Instance: req.GetInstance()}, SettleMs: int32(settle.Milliseconds()),
	}))
	if err != nil {
		return Result{Message: msg + "\n(the view after it: " + err.Error() + ")", JSON: out}, nil
	}
	if js, err := protojson.Marshal(after.Msg); err == nil {
		out.Surface = js
	}
	return Result{Message: msg + "\n" + FormatSurface(after.Msg), JSON: out}, nil
}

// commandElement finds a command element by key, or by its command name when that names
// exactly one; nil otherwise (Act then refuses or forwards it).
func commandElement(els []*v1.SurfaceElement, key, action string) *v1.SurfaceElement {
	var found *v1.SurfaceElement
	for _, el := range els {
		switch {
		case key != "" && el.GetKey() == key:
			if el.GetKind() == "command" && (action == "" || action == el.GetAction()) {
				return el
			}
			return nil
		case key == "" && el.GetKind() == "command" && el.GetAction() == action:
			if found != nil {
				return nil
			}
			found = el
		}
	}
	return found
}

// argString is a form value as a command arg, as the GUI sends it: a toggle "true" or
// "false", a multiple select's values joined with ",".
func argString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			parts[i] = argString(e)
		}
		return strings.Join(parts, ",")
	case nil:
		return ""
	}
	b, _ := json.Marshal(v)
	return string(b)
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

// FormatSurface is plugin.surface's output: the instance, its state, what its page did not
// catch, the view's JSON (indented) and the elements that act.
func FormatSurface(res *v1.GetSurfaceResponse) string {
	var sb strings.Builder
	st := res.GetState()
	fmt.Fprintf(&sb, "instance %s: %s\n", st.GetInstance(), surfaceStateWords(st))
	for _, e := range pageErrorLines(st) {
		sb.WriteString(e + "\n")
	}
	v := res.GetView()
	if v == nil {
		sb.WriteString("(no view yet)")
		return sb.String()
	}
	fmt.Fprintf(&sb, "view version %d", v.GetVersion())
	if v.GetHostRendered() {
		sb.WriteString(" (made by Code Foundry: the plugin's view was invalid)")
	}
	sb.WriteString(":\n")
	var buf bytes.Buffer
	if json.Indent(&buf, []byte(v.GetViewJson()), "", "  ") == nil {
		sb.Write(buf.Bytes())
	} else {
		sb.WriteString(v.GetViewJson())
	}
	if len(res.GetElements()) > 0 {
		sb.WriteString("\nelements:\n")
		tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
		// NODE is a tab's tabs node or a select's master-detail: two tabs nodes' tabs
		// look alike otherwise.
		_, _ = fmt.Fprintln(tw, "  KEY\tKIND\tACTION\tLABEL\tFORM\tNODE")
		for _, el := range res.GetElements() {
			action := el.GetAction()
			for _, k := range slices.Sorted(maps.Keys(el.GetArgs())) {
				action += " " + k + "=" + el.GetArgs()[k]
			}
			_, _ = fmt.Fprintf(tw, "  %s\t%s\t%s\t%s\t%s\t%s\n", el.GetKey(), el.GetKind(), action, el.GetLabel(), el.GetForm(), el.GetNode())
		}
		_ = tw.Flush()
	}
	return strings.TrimRight(sb.String(), "\n")
}

// FormatSurfaceUpdate is one WatchSurface update as plugin.surface --watch prints it;
// "" for a heartbeat.
func FormatSurfaceUpdate(u *v1.SurfaceUpdate) string {
	switch {
	case u.GetState() != nil:
		return strings.Join(append([]string{"state: " + surfaceStateWords(u.GetState())}, pageErrorLines(u.GetState())...), "\n")
	case u.GetView() != nil:
		v := u.GetView()
		return fmt.Sprintf("view version %d: %s", v.GetVersion(), v.GetViewJson())
	case u.GetAppend() != nil:
		a := u.GetAppend()
		text := a.GetText()
		for _, l := range a.GetLines() {
			text += l.GetText() + "\n"
		}
		return fmt.Sprintf("append to %s (version %d): %q", a.GetKey(), a.GetVersion(), text)
	case u.GetToast() != nil:
		if d := u.GetToast().GetDescription(); d != "" {
			return fmt.Sprintf("toast %s: %s — %s", u.GetToast().GetLevel(), u.GetToast().GetText(), d)
		}
		return fmt.Sprintf("toast %s: %s", u.GetToast().GetLevel(), u.GetToast().GetText())
	}
	return ""
}
