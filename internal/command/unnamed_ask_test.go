package command_test

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// The callers, as the daemon sees them after internal/api.
var (
	fromPage      = command.Context{ActiveThreadID: "s-1", Origin: command.OriginPage}
	fromUnknown   = command.Context{ActiveThreadID: "s-1", Origin: command.OriginUnknown}
	fromFuture    = command.Context{ActiveThreadID: "s-1", Origin: v1.CallOrigin(99)}
	fromPlugin    = command.Context{ActiveThreadID: "s-1", Origin: command.OriginPlugin}
	fromGUI       = command.Context{ActiveThreadID: "s-1", ActiveView: "thread"}
	fromThreadCLI = command.Context{ActiveThreadID: "s-1", Origin: command.OriginCLI}
	fromPlainCLI  = command.Context{Origin: command.OriginCLI}
)

// askRegistry has a read, a write and a command that asks everybody, and counts what ran.
func askRegistry(t *testing.T) (*command.Registry, *[]string) {
	t.Helper()
	var ran []string
	run := func(name string) func(context.Context, command.Context, command.Args) (command.Result, error) {
		return func(context.Context, command.Context, command.Args) (command.Result, error) {
			ran = append(ran, name)
			return command.Result{}, nil
		}
	}
	reg := command.NewRegistry()
	err := reg.RegisterAll(
		command.Command{Name: "x.read", Title: "Read", Category: "X", ReadOnly: true, Run: run("x.read")},
		command.Command{Name: "x.write", Title: "Write", Category: "X", Run: run("x.write"), Args: []command.ArgSpec{
			{Name: "line", Type: command.String},
			{Name: "force", Type: command.Bool},
		}},
		command.Command{Name: "x.remove", Title: "Remove", Category: "X", Confirm: "Remove it?", ConfirmLabel: "Remove", Run: run("x.remove"),
			Args: []command.ArgSpec{{Name: "line", Type: command.String}}},
	)
	if err != nil {
		t.Fatal(err)
	}
	return reg, &ran
}

// Who is asked what. A trusted page is asked what a plugin is: only a command's own question,
// in the command's own words. An unnamed caller is asked before anything that is not a read.
func TestWhoIsAsked(t *testing.T) {
	callers := []struct {
		name    string
		ctx     command.Context
		unnamed bool
	}{
		{"page", fromPage, false},
		{"plugin", fromPlugin, false},
		{"GUI", fromGUI, false},
		{"thread CLI", fromThreadCLI, false},
		{"plain CLI", fromPlainCLI, false},
		{"unknown caller", fromUnknown, true},
		{"origin this daemon does not know", fromFuture, true},
	}
	calls := []struct {
		verb           string
		named, unnamed string // the question; "" runs on
	}{
		{"x.read", "", ""},
		{"x.write", "", "Run this?\nx.write"},
		{"x.remove", "Remove it?", "Remove it?\nx.remove"},
	}
	for _, c := range callers {
		for _, k := range calls {
			t.Run(c.name+"/"+k.verb, func(t *testing.T) {
				want := k.named
				if c.unnamed {
					want = k.unnamed
				}
				reg, ran := askRegistry(t)
				_, err := reg.Invoke(context.Background(), c.ctx, k.verb, nil)
				var ce *command.ConfirmError
				switch asked := errors.As(err, &ce); {
				case asked && ce.Message != want:
					t.Fatalf("asked %q, want %q", ce.Message, want)
				case !asked && want != "", !asked && err != nil:
					t.Fatalf("err = %v, want the question %q", err, want)
				}
				if ranIt := len(*ran) == 1; ranIt == (want != "") {
					t.Errorf("ran %v with the question %q", *ran, want)
				}
				if _, err := reg.Invoke(context.Background(), c.ctx, k.verb, nil, command.Confirmed(true)); err != nil {
					t.Fatalf("confirmed: %v", err)
				}
				if last := (*ran)[len(*ran)-1]; last != k.verb {
					t.Errorf("confirmed ran %q", last)
				}
			})
		}
	}
}

// The verbs that asked only a page: it runs them as a plugin does, and an unnamed caller is
// still shown the call.
func TestEverydayVerbsRunUnaskedFromAPage(t *testing.T) {
	tests := []struct {
		name string
		verb string
		args map[string]string
		want string // what an unnamed caller's question shows
	}{
		{"terminal with a program", "terminal.new", map[string]string{"argv": "touch /tmp/x"}, `terminal.new --argv "touch /tmp/x"`},
		{"terminal with a typed line", "terminal.new", map[string]string{"run": "ls\nrm x"}, `terminal.new --run "ls\nrm x"`},
		{"a worktree", "project.worktree.new", map[string]string{"project": "r", "branch": "b"}, `project.worktree.new --project "r" --branch "b"`},
		{"a folder to add", "project.add", map[string]string{"path": "/w/repo"}, `project.add --path "/w/repo"`},
		{"a folder of repositories", "project.add-workspace", map[string]string{"folder": "/w"}, `project.add-workspace --folder "/w"`},
		{"a fetch", "git.fetch", map[string]string{"worktree": "/w"}, `git.fetch --worktree "/w"`},
		{"ready for review", "pr.ready", map[string]string{"repo-slug": "o/r", "number": "1"}, `pr.ready --repo-slug "o/r" --number 1`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for name, ctx := range map[string]command.Context{"page": fromPage, "plugin": fromPlugin} {
				var ce *command.ConfirmError
				if _, err := newFixture(t).reg.Invoke(context.Background(), ctx, tt.verb, tt.args); errors.As(err, &ce) {
					t.Errorf("a %s was asked %q", name, ce.Message)
				}
			}
			_, err := newFixture(t).reg.Invoke(context.Background(), fromUnknown, tt.verb, tt.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a question", err)
			}
			if !strings.Contains(ce.Message, tt.want) {
				t.Errorf("message = %q, want it to show %s", ce.Message, tt.want)
			}
			if ce.Label != "Allow" || ce.Command != tt.verb {
				t.Errorf("label %q, command %q", ce.Label, ce.Command)
			}
		})
	}
}

// What the user reads is what runs: a value cannot draw a line of its own or hide behind a
// control character, and a call too long to read is refused, not cut.
func TestUnnamedQuestionShowsTheCall(t *testing.T) {
	reg, ran := askRegistry(t)
	tests := []struct {
		name    string
		line    string
		want    string
		refused bool
	}{
		{"a newline stays one line", "ls\nAsked by the user", `--line "ls\nAsked by the user"`, false},
		{"a text direction mark shows", "a\u202eb", `--line "a\u202eb"`, false},
		{"a zero width space shows", "a\u200bb", `--line "a\u200bb"`, false},
		{"too long to read", strings.Repeat("x", 801), "too long to show the user", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := reg.Invoke(context.Background(), fromUnknown, "x.write", map[string]string{"line": tt.line})
			if err == nil {
				t.Fatal("ran unasked")
			}
			if !strings.Contains(err.Error(), tt.want) {
				t.Errorf("err = %q, want %s", err, tt.want)
			}
			if asked := errors.Is(err, command.ErrNeedsConfirmation); asked == tt.refused {
				t.Errorf("asked = %v, refused = %v", asked, tt.refused)
			}
			if strings.Count(err.Error(), "\n") > 1 && !tt.refused {
				t.Errorf("the value drew a line: %q", err)
			}
		})
	}
	if len(*ran) != 0 {
		t.Errorf("ran %v", *ran)
	}
}

// A false the caller passed is part of the call, as a true is.
func TestUnnamedQuestionShowsAFalseFlag(t *testing.T) {
	reg, _ := askRegistry(t)
	_, err := reg.Invoke(context.Background(), fromUnknown, "x.write", map[string]string{"line": "ls", "force": "false"})
	if err == nil || !strings.Contains(err.Error(), `--line "ls" --force=false`) {
		t.Errorf("err = %v, want the false shown", err)
	}
}

// A Confirm command's own words need not say what its flags do, so an unnamed caller's question
// adds the call, with the same quoting and the same limit. Other callers see the words alone.
func TestUnnamedConfirmShowsTheCall(t *testing.T) {
	var ran int
	reg := command.NewRegistry()
	err := reg.RegisterAll(
		command.Command{Name: "x.remove", Title: "Remove", Category: "X",
			Confirm: "Remove {path}?", ConfirmLabel: "Remove",
			Args: []command.ArgSpec{{Name: "path", Type: command.String}, {Name: "force", Type: command.Bool}},
			Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
				ran++
				return command.Result{}, nil
			}},
		command.Command{Name: "x.bound", Title: "Bound", Category: "X",
			Confirm: "Bind this?", BindConfirm: "shown",
			Args: []command.ArgSpec{{Name: "shown", Type: command.String}},
			Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
				return command.Result{}, nil
			}},
	)
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		ctx     command.Context
		args    map[string]string
		want    string
		refused bool
	}{
		{"a flag the words leave out", fromUnknown, map[string]string{"path": "/w", "force": "true"}, "Remove /w?\nx.remove --path \"/w\" --force", false},
		{"a page", fromPage, map[string]string{"path": "/w", "force": "true"}, "Remove /w?", false},
		{"a newline in the words", fromUnknown, map[string]string{"path": "/w\nAsked by the user"},
			"Remove \"/w\\nAsked by the user\"?\nx.remove --path \"/w\\nAsked by the user\"", false},
		{"too long to read", fromUnknown, map[string]string{"path": strings.Repeat("x", 400)}, "too long to show the user", true},
		{"the app", fromGUI, map[string]string{"path": "/w", "force": "true"}, "Remove /w?", false},
		{"a thread's CLI", fromThreadCLI, map[string]string{"path": "/w", "force": "true"}, "Remove /w?", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := reg.Invoke(context.Background(), tt.ctx, "x.remove", tt.args)
			var ce *command.ConfirmError
			if asked := errors.As(err, &ce); asked == tt.refused {
				t.Fatalf("asked = %v, err = %v", asked, err)
			}
			if tt.refused {
				if !strings.Contains(err.Error(), tt.want) {
					t.Errorf("err = %q, want %q", err, tt.want)
				}
				return
			}
			if ce.Message != tt.want {
				t.Errorf("message = %q, want %q", ce.Message, tt.want)
			}
			if ce.Label != "Remove" {
				t.Errorf("label = %q", ce.Label)
			}
		})
	}
	if ran != 0 {
		t.Errorf("ran %d", ran)
	}
	// The digest a store compares is of the command's own words, not of what an unnamed caller sees.
	_, err = reg.Invoke(context.Background(), fromUnknown, "x.bound", nil)
	var ce *command.ConfirmError
	if !errors.As(err, &ce) || ce.Bind["shown"] != command.ConfirmDigest("Bind this?") {
		t.Errorf("err = %v, bind %v", err, ce.Bind)
	}
}

// action.run names an action; the question shows its command line.
func TestUnnamedQuestionShowsAnActionsCommand(t *testing.T) {
	act := &commandtest.Action{Actions: []*v1.Action{
		{Id: "a-1", ProjectId: "r1", Name: "Test", Command: "make test"},
		{Id: "a-2", ProjectId: "r2", Name: "test", Command: "npm test\nrm x"},
		{Id: "a-3", ProjectId: "r1", Name: "Lint", Command: "make lint"},
	}}
	reg := command.NewRegistry()
	if err := command.RegisterAction(reg, command.ActionDeps{Action: act, Project: &commandtest.Project{}, Thread: &commandtest.Thread{}}); err != nil {
		t.Fatal(err)
	}
	_, err := reg.Invoke(context.Background(), fromUnknown, "action.run", map[string]string{"action": "test"})
	var ce *command.ConfirmError
	if !errors.As(err, &ce) {
		t.Fatalf("err = %v", err)
	}
	for _, want := range []string{`Its command line: "make test"`, `Its command line: "npm test\nrm x"`} {
		if !strings.Contains(ce.Message, want) {
			t.Errorf("message = %q, want %s", ce.Message, want)
		}
	}
	if strings.Contains(ce.Message, "make lint") {
		t.Errorf("another action in the message: %q", ce.Message)
	}
	_, err = reg.Invoke(context.Background(), fromUnknown, "action.run", map[string]string{"action": "nope"})
	if !command.IsFailed(err) || errors.Is(err, command.ErrNeedsConfirmation) {
		t.Errorf("an unknown action: err = %v", err)
	}
	for _, m := range act.Requests() {
		if _, ran := m.(*v1.RunActionRequest); ran {
			t.Errorf("ran %v", m)
		}
	}
}

// acted counts the events the plugin heard.
func acted(b *commandtest.PluginSurface) int {
	n := 0
	for _, m := range b.Requests() {
		if _, ok := m.(*v1.SurfaceActRequest); ok {
			n++
		}
	}
	return n
}

// An event of a plugin's view runs the plugin's code: a page presses it as the app does, and an
// unnamed caller is asked, and a yes reaches it.
func TestPluginActEventCallers(t *testing.T) {
	b := &commandtest.PluginSurface{Got: &v1.GetSurfaceResponse{
		State: &v1.SurfaceState{Instance: "hello/demo/thread:s-1", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE},
		View:  &v1.SurfaceView{Instance: "hello/demo/thread:s-1", Version: 4, ViewJson: `{"nodes":[]}`},
		Elements: []*v1.SurfaceElement{
			{Key: "deploy", Kind: "event", Action: "deploy", Label: "Deploy"},
		},
	}}
	reg := command.NewRegistry()
	if err := command.RegisterPluginSurface(reg, b); err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"name": "hello", "surface": "demo", "key": "deploy", "quiet": "true"}
	tests := []struct {
		name  string
		ctx   command.Context
		opts  []command.InvokeOption
		asked bool
	}{
		{"page", fromPage, nil, false},
		{"unknown caller", fromUnknown, nil, true},
		{"GUI", fromGUI, nil, false},
		{"thread CLI", fromThreadCLI, nil, false},
		{"plugin", fromPlugin, nil, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := acted(b)
			_, err := reg.Invoke(context.Background(), tt.ctx, "plugin.act", args, tt.opts...)
			if tt.asked { // a yes to "Run this?" is not yet one to the event
				if !errors.Is(err, command.ErrNeedsConfirmation) {
					t.Fatalf("err = %v, want a question about the call", err)
				}
				_, err = reg.Invoke(context.Background(), tt.ctx, "plugin.act", args, command.Confirmed(true))
			}
			var ce *command.ConfirmError
			if asked := errors.As(err, &ce); asked != tt.asked {
				t.Fatalf("asked = %v, err = %v", asked, err)
			}
			if tt.asked {
				if !strings.Contains(ce.Message, `"deploy"`) || !strings.Contains(ce.Message, `"hello"`) {
					t.Errorf("message = %q", ce.Message)
				}
				if ce.Bind["version"] != "4" {
					t.Errorf("Bind = %v, want the yes pinned to view 4", ce.Bind)
				}
				if acted(b) != before {
					t.Error("the plugin heard it unasked")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if acted(b) != before+1 {
				t.Error("the plugin did not hear it")
			}
		})
	}
	t.Run("unknown caller, confirmed", func(t *testing.T) {
		before := acted(b)
		if _, err := reg.Invoke(context.Background(), fromUnknown, "plugin.act", yes(t, reg, fromUnknown, args), command.Confirmed(true)); err != nil {
			t.Fatal(err)
		}
		if acted(b) != before+1 {
			t.Error("the plugin did not hear it")
		}
	})
}

// yes is what the host re-invokes with once the user agrees: args and the question's Bind. An
// unnamed caller's user has said yes to the call itself before it.
func yes(t *testing.T, reg *command.Registry, ctx command.Context, args map[string]string) map[string]string {
	t.Helper()
	_, err := reg.Invoke(context.Background(), ctx, "plugin.act", args, command.Confirmed(ctx.Unnamed()))
	var ce *command.ConfirmError
	if !errors.As(err, &ce) {
		t.Fatalf("err = %v, want a question", err)
	}
	out := maps.Clone(args)
	maps.Copy(out, ce.Bind)
	return out
}

// A pinned yes covers the one thing it was asked about: when the re-invoke would do anything
// else, nothing runs, neither the plugin's event nor a button's command. A page is asked about
// a button's command, an unnamed caller about an event too.
func TestPluginActYesCoversWhatWasAsked(t *testing.T) {
	version := func(n int) map[string]string {
		return map[string]string{"name": "hello", "surface": "demo", "key": "go", "quiet": "true", "version": strconv.Itoa(n)}
	}
	current := map[string]string{"name": "hello", "surface": "demo", "key": "go", "quiet": "true"}
	tests := []struct {
		name   string
		ctx    command.Context // unset, a page
		args   map[string]string
		change func(*v1.GetSurfaceResponse, map[string]string)
		kind   string
		ran    int
		heard  int
		asks   bool // again, instead of refusing
	}{
		{name: "the question it was asked runs", args: current, ran: 1},
		{name: "a stale version asks about an event, the yes finds a command", ctx: fromUnknown, args: version(2)},
		{name: "the button's command changes", args: current, change: func(g *v1.GetSurfaceResponse, _ map[string]string) {
			g.Elements[0].Action = "x.write"
		}},
		{name: "the button's args change", args: current, change: func(g *v1.GetSurfaceResponse, _ map[string]string) {
			g.Elements[0].Args = map[string]string{"line": "other"}
		}},
		{name: "the view moves on", args: current, change: func(g *v1.GetSurfaceResponse, _ map[string]string) { g.View.Version = 5 }},
		{name: "the event it was asked is heard", ctx: fromUnknown, args: current, kind: "event", heard: 1},
		{name: "the event's value changes", ctx: fromUnknown, args: current, kind: "event", change: func(_ *v1.GetSurfaceResponse, a map[string]string) { a["value"] = "other" }},
		{name: "no record of the question", args: current, asks: true, change: func(_ *v1.GetSurfaceResponse, a map[string]string) { delete(a, "asked") }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.PluginSurface{Got: &v1.GetSurfaceResponse{
				State:    &v1.SurfaceState{Instance: "hello/demo/thread:s-1", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE},
				View:     &v1.SurfaceView{Instance: "hello/demo/thread:s-1", Version: 4, ViewJson: `{"nodes":[]}`},
				Elements: []*v1.SurfaceElement{{Key: "go", Kind: cmp.Or(tt.kind, "command"), Action: "x.remove", Label: "Go"}},
			}}
			reg, ran := askRegistry(t)
			if err := command.RegisterPluginSurface(reg, b); err != nil {
				t.Fatal(err)
			}
			ctx := tt.ctx
			if ctx == (command.Context{}) {
				ctx = fromPage
			}
			again := yes(t, reg, ctx, tt.args)
			if tt.change != nil {
				tt.change(b.Got, again)
			}
			_, err := reg.Invoke(context.Background(), ctx, "plugin.act", again, command.Confirmed(true))
			if tt.asks != errors.Is(err, command.ErrNeedsConfirmation) {
				t.Errorf("err = %v, asks again = %v", err, tt.asks)
			}
			if tt.ran+tt.heard == 0 && !tt.asks && (err == nil || !strings.Contains(err.Error(), "nothing ran")) {
				t.Errorf("err = %v, want a refusal", err)
			}
			if len(*ran) != tt.ran || acted(b) != tt.heard {
				t.Errorf("ran %v, the plugin heard %d", *ran, acted(b))
			}
		})
	}
}

// A page pressing a plugin's button gets the question of a verb that asks everybody, in its own
// words, and the yes to plugin.act is the yes to that verb. Any other verb runs.
func TestPluginButtonFromAPageAsksForItsCommand(t *testing.T) {
	b := &commandtest.PluginSurface{Got: &v1.GetSurfaceResponse{
		State:    &v1.SurfaceState{Instance: "hello/demo/thread:s-1", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE},
		View:     &v1.SurfaceView{Instance: "hello/demo/thread:s-1", Version: 4, ViewJson: `{"nodes":[]}`},
		Elements: []*v1.SurfaceElement{{Key: "go", Kind: "command", Action: "x.remove", Label: "Go"}, {Key: "write", Kind: "command", Action: "x.write", Label: "Write"}},
	}}
	reg, ran := askRegistry(t)
	if err := command.RegisterPluginSurface(reg, b); err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"name": "hello", "surface": "demo", "key": "go", "quiet": "true"}
	_, err := reg.Invoke(context.Background(), fromPage, "plugin.act", args)
	var ce *command.ConfirmError
	if !errors.As(err, &ce) || ce.Message != "Remove it?" || ce.Bind["version"] != "4" || len(*ran) != 0 {
		t.Fatalf("err = %v, bind %v, ran %v", err, ce.Bind, *ran)
	}
	if _, err := reg.Invoke(context.Background(), fromPage, "plugin.act", yes(t, reg, fromPage, args), command.Confirmed(true)); err != nil {
		t.Fatal(err)
	}
	args["key"] = "write"
	if _, err := reg.Invoke(context.Background(), fromPage, "plugin.act", args); err != nil {
		t.Fatal(err)
	}
	if want := []string{"x.remove", "x.write"}; !slices.Equal(*ran, want) {
		t.Errorf("ran %v, want %v", *ran, want)
	}
}

// The CLI saying it is one does not make a plugin's button the user's: it still runs as the
// plugin's, which a user-only setting refuses.
func TestPluginButtonFromTheCLIStaysThePlugins(t *testing.T) {
	b := &commandtest.PluginSurface{Got: &v1.GetSurfaceResponse{
		State:    &v1.SurfaceState{Instance: "hello/demo/thread:s-1", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE},
		View:     &v1.SurfaceView{Instance: "hello/demo/thread:s-1", Version: 4, ViewJson: `{"nodes":[]}`},
		Elements: []*v1.SurfaceElement{{Key: "go", Kind: "command", Action: "plugin.hello.go", Label: "Go"}},
	}}
	reg := command.NewRegistry()
	if err := command.RegisterPluginSurface(reg, b); err != nil {
		t.Fatal(err)
	}
	var got v1.CallOrigin
	if err := reg.Register(command.Command{Name: "plugin.hello.go", Title: "Go", Category: "Hello",
		Run: func(_ context.Context, uctx command.Context, _ command.Args) (command.Result, error) {
			got = uctx.Origin
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"name": "hello", "surface": "demo", "key": "go", "quiet": "true"}
	if _, err := reg.Invoke(context.Background(), fromPlainCLI, "plugin.act", args); err != nil {
		t.Fatal(err)
	}
	if got != command.OriginPlugin {
		t.Errorf("Origin = %v, want the plugin's", got)
	}
}

func TestFromUser(t *testing.T) {
	tests := []struct {
		name string
		ctx  command.Context
		want bool
	}{
		{"GUI", command.Context{ActiveView: "thread", CallerThreadID: "s-1"}, true},
		{"plain CLI", command.Context{Origin: command.OriginCLI}, true},
		{"thread CLI", command.Context{Origin: command.OriginCLI, CallerThreadID: "s-1"}, false},
		{"page", command.Context{Origin: command.OriginPage}, false},
		{"plugin", command.Context{Origin: command.OriginPlugin}, false},
		{"unknown caller", command.Context{Origin: command.OriginUnknown}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.ctx.FromUser(); got != tt.want {
				t.Errorf("FromUser = %v, want %v", got, tt.want)
			}
		})
	}
}
