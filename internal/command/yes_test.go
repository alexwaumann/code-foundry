package command_test

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
)

// asked is the question err is, nil when it is none.
func asked(err error) *command.ConfirmError {
	var ce *command.ConfirmError
	if errors.As(err, &ce) {
		return ce
	}
	return nil
}

// A yes up front answers a command's own question for a caller with a name, and nothing for one
// without: the daemon asks those about the call itself, and nobody has seen it.
func TestYesAnswersTheCommandsOwnQuestion(t *testing.T) {
	callers := []struct {
		name string
		ctx  command.Context
		runs bool
	}{
		{"page", fromPage, true},
		{"plugin", fromPlugin, true},
		{"GUI", fromGUI, true},
		{"thread CLI", fromThreadCLI, true},
		{"unknown caller", fromUnknown, false},
		{"origin this daemon does not know", fromFuture, false},
	}
	for _, c := range callers {
		for _, verb := range []string{"x.write", "x.remove"} {
			t.Run(c.name+"/"+verb, func(t *testing.T) {
				reg, ran := askRegistry(t)
				_, err := reg.Invoke(context.Background(), c.ctx, verb, nil, command.Yes("page"))
				if c.runs && (err != nil || !slices.Equal(*ran, []string{verb})) {
					t.Errorf("err = %v, ran %v, want it to run", err, *ran)
				}
				if !c.runs && (asked(err) == nil || len(*ran) != 0) {
					t.Errorf("err = %v, ran %v, want the question", err, *ran)
				}
			})
		}
	}
	t.Run("from nobody it says nothing", func(t *testing.T) {
		reg, ran := askRegistry(t)
		if _, err := reg.Invoke(context.Background(), fromPage, "x.remove", nil, command.Yes("")); asked(err) == nil || len(*ran) != 0 {
			t.Errorf("err = %v, ran %v, want the question", err, *ran)
		}
	})
}

// The log names the caller and the command of a question that was skipped, and only of one: a
// yes to a call that asks nothing is no news.
func TestYesIsLoggedWhenItSkipsAQuestion(t *testing.T) {
	loses := false
	reg, _ := askRegistry(t)
	if err := reg.Register(command.Command{Name: "x.close", Title: "Close", Category: "X", Confirm: "Close it?",
		ConfirmIf: func(context.Context, command.Context, command.Args) bool { return loses },
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	var log bytes.Buffer
	reg.SetLogger(slog.New(slog.NewTextHandler(&log, nil)))
	tests := []struct {
		name  string
		verb  string
		loses bool
		opt   command.InvokeOption
		want  string // in the one line; "" logs nothing
	}{
		{"one that always asks", "x.remove", false, command.Yes("plugin:hello"), "caller=plugin:hello command=x.remove yes=true"},
		{"one that would lose something", "x.close", true, command.Yes("page"), "caller=page command=x.close yes=true"},
		{"one that loses nothing this time", "x.close", false, command.Yes("page"), ""},
		{"one that never asks", "x.write", false, command.Yes("page"), ""},
		{"a question the user answered", "x.remove", false, command.Confirmed(true), ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			log.Reset()
			loses = tt.loses
			if _, err := reg.Invoke(context.Background(), fromPage, tt.verb, nil, tt.opt); err != nil {
				t.Fatal(err)
			}
			if got := log.String(); !strings.Contains(got, tt.want) || strings.Count(got, "\n") != min(len(tt.want), 1) {
				t.Errorf("log = %q, want %q", got, tt.want)
			}
		})
	}
}

// needsConsent are the commands whose question is the user's consent to run somebody's code.
// Taking a name off lets a page or a plugin bring in other code on its own word.
var needsConsent = []string{"plugin.dev", "plugin.enable", "plugin.install"}

func TestConsentIsNeverGivenForTheUser(t *testing.T) {
	var got []string
	f := newFixture(t)
	for _, l := range f.reg.List(command.Context{}, true) {
		if c, _ := f.reg.Get(l.Name); c.Consent {
			got = append(got, l.Name)
		}
	}
	slices.Sort(got)
	if !slices.Equal(got, needsConsent) {
		t.Errorf("commands with Consent = %q, want %q", got, needsConsent)
	}

	reg, b := pluginFixture(t)
	if err := command.RegisterPluginRegistry(reg, &commandtest.PluginRegistry{}, nil); err != nil {
		t.Fatal(err)
	}
	calls := map[string]map[string]string{
		"plugin.enable":  {"name": "hello"},
		"plugin.dev":     {"path": "/src/hello"},
		"plugin.install": {"ref": "o/hello", "enable": "true"},
	}
	for _, verb := range needsConsent {
		for name, ctx := range map[string]command.Context{"page": fromPage, "plugin": fromPlugin, "GUI": fromGUI} {
			t.Run(name+"/"+verb, func(t *testing.T) {
				before := len(b.Requests())
				_, err := reg.Invoke(context.Background(), ctx, verb, calls[verb], command.Yes(name))
				if asked(err) == nil {
					t.Fatalf("err = %v, want the question", err)
				}
				for _, m := range b.Requests()[before:] { // a dry run is how the question gets its words
					if dev, ok := m.(*v1.DevPluginRequest); ok && !dev.GetDryRun() {
						t.Errorf("it ran: %v", m)
					}
					if _, ok := m.(*v1.EnablePluginRequest); ok {
						t.Errorf("it ran: %v", m)
					}
				}
			})
		}
	}
}

// Yes is the CLI's --yes, which does not answer the second question about uncommitted work.
func TestYesLeavesUncommittedWorkAsked(t *testing.T) {
	var removed []bool // force of each
	p := &commandtest.Project{
		Projects: []*v1.Project{{Id: "r1", Name: "app", Path: "/src/app", Git: true, Worktrees: []*v1.Worktree{{Path: "/src/app"}, {Path: "/wt/app-fix", Branch: "cf/fix"}}}},
		OnRemoveWorktree: func(r *v1.RemoveWorktreeRequest) error {
			removed = append(removed, r.GetForce())
			if r.GetForce() {
				return nil
			}
			return uncommittedErr(&v1.Worktree{ProjectId: "r1", Path: "/wt/app-fix", Branch: "cf/fix", Status: &v1.GitStatus{Dirty: true, Modified: 2}})
		},
	}
	reg := command.NewRegistry()
	if err := command.RegisterProject(reg, p, nil); err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"path": "/wt/app-fix"}
	for name, opt := range map[string]command.InvokeOption{"yes": command.Yes("page"), "--yes": command.Confirmed(true)} {
		_, err := reg.Invoke(context.Background(), fromPage, "project.worktree.remove", args, opt)
		if ce := asked(err); ce == nil || !maps.Equal(ce.Args, map[string]string{"force": "true"}) {
			t.Fatalf("%s: err = %v, want the question about uncommitted work", name, err)
		}
	}
	args["force"] = "true"
	if _, err := reg.Invoke(context.Background(), fromPage, "project.worktree.remove", args, command.Yes("page")); err != nil {
		t.Fatal(err)
	}
	if want := []bool{false, false, true}; !slices.Equal(removed, want) {
		t.Errorf("removed with force %v, want %v", removed, want)
	}
}

// A yes to file.export replaces what is there, as the CLI's does; one that names the file the
// user was shown still refuses another.
func TestYesToAFileExport(t *testing.T) {
	args := map[string]string{"path": "rows.csv", "text": "new\n"}
	t.Run("replaces", func(t *testing.T) {
		h := newExportHome(t, false)
		if _, err := h.reg.Invoke(context.Background(), exportPage, "file.export", args, command.Yes("page")); err != nil {
			t.Fatal(err)
		}
		if got := h.read(t, "src/app/rows.csv"); got != "new\n" {
			t.Errorf("rows.csv = %q", got)
		}
	})
	t.Run("refuses what changed since it was shown", func(t *testing.T) {
		h := newExportHome(t, false)
		a := maps.Clone(args)
		a["replaces"] = "another file"
		if _, err := h.reg.Invoke(context.Background(), exportPage, "file.export", a, command.Yes("page")); err == nil || asked(err) != nil {
			t.Fatalf("err = %v, want a refusal", err)
		}
		if got := h.read(t, "src/app/rows.csv"); got != "old\n" {
			t.Errorf("rows.csv = %q", got)
		}
	})
}

// yesSurface is a plugin's view with a button of each kind that matters to a yes.
func yesSurface() *commandtest.PluginSurface {
	el := func(key, verb string, yes bool) *v1.SurfaceElement {
		return &v1.SurfaceElement{Key: key, Kind: "command", Action: verb, Label: key, Yes: yes}
	}
	return &commandtest.PluginSurface{Got: &v1.GetSurfaceResponse{
		State: &v1.SurfaceState{Instance: "hello/demo/thread:s-1", Phase: v1.SurfacePhase_SURFACE_PHASE_LIVE},
		View:  &v1.SurfaceView{Instance: "hello/demo/thread:s-1", Version: 4, ViewJson: `{"nodes":[]}`},
		Elements: []*v1.SurfaceElement{el("asks", "x.remove", false), el("says-yes", "x.remove", true), el("consent-yes", "x.trust", true),
			el("consent", "x.trust", false), {Key: "event", Kind: "event", Action: "event", Label: "event"}},
	}}
}

// A plugin's button says yes to its command when its author wrote that on it, and passes on the
// yes of whoever presses it. Consent stays asked through both.
func TestYesThroughAPluginsButton(t *testing.T) {
	tests := []struct {
		name string
		ctx  command.Context
		key  string
		args map[string]string
		opt  command.InvokeOption
		ran  string // the command, or the event; "" asks
		by   string // in the log
		fail string // refused with this, not asked
	}{
		{name: "a button with its own yes", ctx: fromGUI, key: "says-yes", ran: "x.remove", by: "caller=plugin:hello"},
		{name: "pressed by a page", ctx: fromPage, key: "says-yes", ran: "x.remove", by: "caller=plugin:hello"},
		{name: "pressed by a thread", ctx: fromThreadCLI, key: "says-yes", ran: "x.remove", by: "caller=plugin:hello"},
		{name: "pressed by nobody known", ctx: fromUnknown, key: "says-yes"},
		{name: "a button without one", ctx: fromPage, key: "asks"},
		{name: "the page's yes", ctx: fromPage, key: "asks", opt: command.Yes("page"), ran: "x.remove", by: "caller=page"},
		{name: "the page's yes to another press", ctx: fromPage, key: "asks", args: map[string]string{"asked": "something else"}, opt: command.Yes("page"), fail: "nothing ran"},
		{name: "a press that names another, on a button with its own yes", ctx: fromPage, key: "says-yes", args: map[string]string{"asked": "something else"}, opt: command.Yes("page"), fail: "nothing ran"},
		{name: "the page's yes to an event", ctx: fromPage, key: "event", opt: command.Yes("page"), ran: "event"},
		{name: "an unnamed caller's yes to an event", ctx: fromUnknown, key: "event", opt: command.Yes("page")},
		{name: "consent behind a button's yes", ctx: fromGUI, key: "consent-yes"},
		{name: "consent behind a page's yes", ctx: fromPage, key: "consent", opt: command.Yes("page")},
		{name: "consent the user gave", ctx: fromGUI, key: "consent", opt: command.Confirmed(true), ran: "x.trust"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, ran := askRegistry(t)
			b := yesSurface()
			if err := command.RegisterPluginSurface(reg, b); err != nil {
				t.Fatal(err)
			}
			if err := reg.Register(command.Command{Name: "x.trust", Title: "Trust", Category: "X", Confirm: "Trust it?", Consent: true,
				Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
					*ran = append(*ran, "x.trust")
					return command.Result{}, nil
				}}); err != nil {
				t.Fatal(err)
			}
			var log bytes.Buffer
			reg.SetLogger(slog.New(slog.NewTextHandler(&log, nil)))
			args := map[string]string{"name": "hello", "surface": "demo", "key": tt.key, "quiet": "true"}
			maps.Copy(args, tt.args)
			var opts []command.InvokeOption
			if tt.opt != nil {
				opts = append(opts, tt.opt)
			}
			_, err := reg.Invoke(context.Background(), tt.ctx, "plugin.act", args, opts...)
			got := strings.Join(*ran, " ")
			if acted(b) > 0 {
				got = "event"
			}
			if got != tt.ran {
				t.Errorf("ran %q, want %q (err = %v)", got, tt.ran, err)
			}
			switch {
			case tt.fail != "":
				if err == nil || asked(err) != nil || !strings.Contains(err.Error(), tt.fail) {
					t.Errorf("err = %v, want it refused", err)
				}
			case (asked(err) != nil) != (tt.ran == ""):
				t.Errorf("err = %v", err)
			case tt.ran != "" && err != nil:
				t.Error(err)
			}
			if !strings.Contains(log.String(), tt.by) || (tt.by == "") != (log.Len() == 0) {
				t.Errorf("log = %q, want %q", log.String(), tt.by)
			}
		})
	}
}

// A notification's button is its plugin's: a yes its author wrote on it, or the caller's.
func TestYesThroughANotificationsButton(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name string
		yes  bool
		opt  command.InvokeOption
		uctx command.Context
		ran  bool
	}{
		{name: "asks", uctx: fromGUI},
		{name: "its own yes", yes: true, uctx: fromGUI, ran: true},
		{name: "its own yes, pressed by a page", yes: true, uctx: fromPage, ran: true},
		{name: "a page's yes", opt: command.Yes("page"), uctx: fromPage, ran: true},
		{name: "an unnamed caller's", yes: true, opt: command.Yes("page"), uctx: fromUnknown},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r, s, calls := newNotificationRegistry(t, nil)
			res, err := s.Post(ctx, notification.Post{Source: "ci", Title: "Hi", Actions: []notification.ActionSpec{{Action: notification.Action{
				Label: "Forget", Kind: notification.KindCommand, Command: "forget", Args: map[string]string{"build": "7"}, Yes: tt.yes}}}})
			if err != nil {
				t.Fatal(err)
			}
			var opts []command.InvokeOption
			if tt.opt != nil {
				opts = append(opts, tt.opt)
			}
			_, err = r.Invoke(ctx, tt.uctx, "notification.act", map[string]string{"id": res.Notification.ID}, opts...)
			if tt.ran != (len(*calls) == 1) || tt.ran != (err == nil) || tt.ran == (asked(err) != nil) {
				t.Errorf("ran %+v, err = %v, want it to run = %v", *calls, err, tt.ran)
			}
		})
	}
}

// Trust in a page is the user's alone: no yes makes it a page's or a plugin's to give.
func TestYesDoesNotTrustAPage(t *testing.T) {
	f := newFixture(t)
	args := map[string]string{"path": "/w/page.html", "revision": "r1", "action": "trust"}
	for name, ctx := range map[string]command.Context{"page": fromPage, "plugin": fromPlugin, "thread CLI": {CallerThreadID: "s-1", ActiveThreadID: "s-1", Origin: command.OriginCLI}} {
		_, err := f.reg.Invoke(context.Background(), ctx, "page.trust.set", args, command.Yes(name))
		if connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("%s: err = %v, want it refused", name, err)
		}
	}
}
