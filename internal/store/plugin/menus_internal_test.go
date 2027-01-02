package plugin

import (
	"context"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// menuFacts: thread s-a has o/r#1, whose checks GitHub Actions ran; s-b has o/r#2, with a
// status alone; s-none has no pull request.
type menuFacts struct{}

func (menuFacts) Thread(id string) (ThreadFacts, bool) {
	switch id {
	case "s-a":
		return ThreadFacts{ID: id, PullRequests: []PullRequestRef{{Slug: "o/r", Number: 1}}}, true
	case "s-b":
		return ThreadFacts{ID: id, PullRequests: []PullRequestRef{{Slug: "o/r", Number: 2}}}, true
	case "s-none":
		return ThreadFacts{ID: id, ProjectID: "p-1", WorktreePath: "/w/none", WorkspaceID: "w-1"}, true
	}
	return ThreadFacts{}, false
}
func (menuFacts) Project(string) (ProjectFacts, bool) { return ProjectFacts{}, false }
func (menuFacts) Workspace(string) (WorkspaceFacts, bool) {
	return WorkspaceFacts{}, false
}
func (menuFacts) Checkout(string) (string, string, string) { return "", "", "" }
func (menuFacts) PullRequestChecks(_ context.Context, _ string, n int) (CheckList, error) {
	if n == 1 {
		return CheckList{Head: "c1", Runs: []CheckRun{{Name: "build", App: "github-actions", Conclusion: "failure"}}}, nil
	}
	return CheckList{Head: "c2", Runs: []CheckRun{{Name: "ci/legacy", URL: "https://ci.example.com/1", Conclusion: "success"}}}, nil
}

// menuCommands is a registry that has the commands named.
type menuCommands map[string]bool

func (c menuCommands) Get(name string) (command.Command, bool) {
	return command.Command{Name: name}, c[name]
}
func (menuCommands) ReplacePrefix(string, []command.Command) error { return nil }
func (menuCommands) Invoke(context.Context, command.Context, string, map[string]string, ...command.InvokeOption) (command.Result, error) {
	return command.Result{}, nil
}

const onActions = `"github-actions" in pr.checks.provider`

func menuManager(registered ...string) *Manager {
	thread := pluginsdk.ArgSpec{Name: "thread", Context: pluginsdk.ArgContextThread}
	pr := pluginsdk.ArgSpec{Name: "pr", Context: pluginsdk.ArgContextPR}
	gha := pluginsdk.Manifest{Name: "gha", DisplayName: "GitHub Actions", Commands: []pluginsdk.CommandSpec{
		{Name: "rerun-failed", Title: "Rerun Failed Jobs", When: onActions, Args: []pluginsdk.ArgSpec{thread}, Menus: []pageapi.PluginMenu{pluginsdk.MenuThread}},
		{Name: "pr-rerun", Title: "Rerun Failed Jobs", When: onActions, Args: []pluginsdk.ArgSpec{pr}, Menus: []pageapi.PluginMenu{pluginsdk.MenuPR}},
		{Name: "cancel", Title: "Cancel Run", Confirm: "Cancel?", When: onActions, Args: []pluginsdk.ArgSpec{thread, pr}, Menus: []pageapi.PluginMenu{pluginsdk.MenuThread, pluginsdk.MenuPR}},
		{Name: "logs", Title: "Show Logs", Args: []pluginsdk.ArgSpec{thread}},
	}}
	acme := pluginsdk.Manifest{Name: "acme", DisplayName: "acme tools", Commands: []pluginsdk.CommandSpec{
		{Name: "ping", Title: "Ping", Args: []pluginsdk.ArgSpec{thread}, Menus: []pageapi.PluginMenu{pluginsdk.MenuThread}},
		{Name: "gone", Title: "Not Registered", Args: []pluginsdk.ArgSpec{thread}, Menus: []pageapi.PluginMenu{pluginsdk.MenuThread}},
	}}
	reg := menuCommands{}
	for _, n := range registered {
		reg[n] = true
	}
	m := &Manager{opts: Options{Bus: bus.New(), Facts: menuFacts{}, Commands: reg, Now: time.Now}, log: slog.New(slog.DiscardHandler)}
	m.snap.Store(&Snapshot{Plugins: []Plugin{{Name: "acme", Manifest: acme}, {Name: "gha", Manifest: gha}}})
	return m
}

// menuWords is a menu as "Plugin: name title[ (unknown)]" lines.
func menuWords(items []pageapi.Command) []string {
	out := []string{}
	for _, c := range items {
		w := c.Category + ": " + strings.TrimPrefix(c.Name, "plugin.") + " --" + c.Arg
		if c.Confirm {
			w += " confirm"
		}
		if c.Unavailable != "" {
			w += " (unknown)"
		}
		if c.Plugin != strings.Split(strings.TrimPrefix(c.Name, "plugin."), ".")[0] || c.Kind != "action" {
			w += " (plugin " + c.Plugin + ", " + string(c.Kind) + ")"
		}
		out = append(out, w)
	}
	return out
}

func TestMenuIsForTheItem(t *testing.T) {
	all := []string{"plugin.gha.rerun-failed", "plugin.gha.pr-rerun", "plugin.gha.cancel", "plugin.gha.logs", "plugin.acme.ping"}
	tests := []struct {
		name string
		menu pageapi.PluginMenu
		item string
		want []string
	}{
		{"thread whose pull request GitHub Actions checks", pluginsdk.MenuThread, "s-a", []string{
			"acme tools: acme.ping --thread", "GitHub Actions: gha.rerun-failed --thread", "GitHub Actions: gha.cancel --thread confirm"}},
		{"thread whose pull request has a status alone", pluginsdk.MenuThread, "s-b", []string{"acme tools: acme.ping --thread"}},
		{"thread without a pull request", pluginsdk.MenuThread, "s-none", []string{"acme tools: acme.ping --thread"}},
		{"pull request GitHub Actions checks", pluginsdk.MenuPR, "o/r#1", []string{
			"GitHub Actions: gha.pr-rerun --pr", "GitHub Actions: gha.cancel --pr confirm"}},
		// Not the thread's (s-a's o/r#1) nor anybody's focused one: this one's own checks.
		{"another pull request", pluginsdk.MenuPR, "o/r#2", []string{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				m := menuManager(all...)
				m.Menu(tt.menu, tt.item) // starts the checks' fetch
				synctest.Wait()
				if got := menuWords(m.Menu(tt.menu, tt.item)); !slices.Equal(got, tt.want) {
					t.Errorf("menu = %q\nwant %q", got, tt.want)
				}
			})
		})
	}
}

// Until the checks are fetched a command that waits on them is offered, not available, with
// why; one of a plugin whose commands are not registered is not offered.
func TestMenuWhileChecksAreUnknown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := menuManager("plugin.gha.rerun-failed", "plugin.acme.ping")
		items := m.Menu(pluginsdk.MenuThread, "s-a")
		want := []string{"acme tools: acme.ping --thread", "GitHub Actions: gha.rerun-failed --thread (unknown)"}
		if got := menuWords(items); !slices.Equal(got, want) {
			t.Fatalf("menu = %q\nwant %q", got, want)
		}
		if r := items[1].Unavailable; !strings.Contains(r, "waits on a pull request's checks") {
			t.Errorf("reason %q", r)
		}
		synctest.Wait()
	})
}

func TestPRArgs(t *testing.T) {
	specs := []pluginsdk.ArgSpec{{Name: "pr", Context: pluginsdk.ArgContextPR}}
	required := []pluginsdk.ArgSpec{{Name: "pr", Context: pluginsdk.ArgContextPR, Required: true}}
	tests := []struct {
		name  string
		specs []pluginsdk.ArgSpec
		uctx  command.Context
		raw   map[string]string
		want  string // the pr arg; "-" for none
		err   string
	}{
		{"given", specs, command.Context{ActiveThreadID: "s-a"}, map[string]string{"pr": "O/R#7"}, "o/r#7", ""},
		{"the tab's", specs, command.Context{ActiveThreadID: "s-a", ActivePullRequest: "o/r#9"}, map[string]string{}, "o/r#9", ""},
		{"the thread's", specs, command.Context{ActiveThreadID: "s-b"}, map[string]string{}, "o/r#2", ""},
		{"none", specs, command.Context{ActiveThreadID: "s-none"}, map[string]string{}, "-", ""},
		{"none, required", required, command.Context{ActiveThreadID: "s-none"}, map[string]string{}, "", "missing --pr"},
		{"not a pull request", specs, command.Context{ActivePullRequest: "o/r"}, map[string]string{}, "", "owner/name#123"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := menuManager()
			got, err := m.prArgs(tt.specs, tt.uctx, tt.raw)
			switch {
			case tt.err != "":
				if err == nil || !strings.Contains(err.Error(), tt.err) {
					t.Fatalf("err %v, want %q", err, tt.err)
				}
				return
			case err != nil:
				t.Fatal(err)
			}
			v, ok := got["pr"]
			if !ok {
				v = "-"
			}
			if v != tt.want {
				t.Errorf("pr = %q, want %q", v, tt.want)
			}
		})
	}
}

// ranCommands is menuCommands that records what it ran, and asks first for plugin.gha.cancel
// until the user agreed.
type ranCommands struct {
	menuCommands
	ran []string
}

func (c *ranCommands) Invoke(_ context.Context, uctx command.Context, name string, raw map[string]string, _ ...command.InvokeOption) (command.Result, error) {
	words := name
	for _, k := range slices.Sorted(maps.Keys(raw)) {
		words += " " + k + "=" + raw[k]
	}
	c.ran = append(c.ran, fmt.Sprintf("%s in %+v", words, uctx))
	if name == "plugin.gha.cancel" && len(c.ran) == 1 {
		return command.Result{}, &command.ConfirmError{Command: name, Title: "Cancel Run", Message: "Cancel?"}
	}
	return command.Result{Message: "done: " + name}, nil
}

// plugin.menu.run runs a command that Menu offers for the item, with the item in its menu arg
// and in its context, as the app's menus do, and refuses one that Menu does not offer there.
func TestMenuRun(t *testing.T) {
	all := []string{"plugin.gha.rerun-failed", "plugin.gha.pr-rerun", "plugin.gha.cancel", "plugin.gha.logs", "plugin.acme.ping"}
	// The page's plugin and tab stay with the command's own context: whose act it is.
	page := command.Context{ActiveThreadID: "s-page", ActiveView: "thread", Origin: command.OriginPage, Plugin: "gha", PageName: "Checks", PageThread: "s-page"}
	tests := []struct {
		name, command string
		menu          pageapi.PluginMenu
		item          string
		known         bool // the checks fetched first
		want          []string
		code          pageapi.ErrorCode
	}{
		{name: "thread", command: "plugin.acme.ping", menu: pluginsdk.MenuThread, item: "s-none",
			want: []string{"plugin.acme.ping thread=s-none in {ActiveTerminalID: ActiveThreadID:s-none ActiveProjectID:p-1 ActiveWorktreePath:/w/none ActiveView: ActiveWorkspaceID:w-1 ActivePullRequest: CallerThreadID: Window:false Agent:false Thread: Search: Origin:CALL_ORIGIN_PAGE ViewFile: AfterClick:true ViewTab: Plugin:gha PageName:Checks PageThread:s-page}"}},
		{name: "pull request", command: "plugin.gha.pr-rerun", menu: pluginsdk.MenuPR, item: "o/r#1", known: true,
			want: []string{"plugin.gha.pr-rerun pr=o/r#1 in {ActiveTerminalID: ActiveThreadID: ActiveProjectID: ActiveWorktreePath: ActiveView: ActiveWorkspaceID: ActivePullRequest:o/r#1 CallerThreadID: Window:false Agent:false Thread: Search: Origin:CALL_ORIGIN_PAGE ViewFile: AfterClick:true ViewTab: Plugin:gha PageName:Checks PageThread:s-page}"}},
		{name: "condition does not hold", command: "plugin.gha.rerun-failed", menu: pluginsdk.MenuThread, item: "s-b", known: true, code: pageapi.NotFound},
		{name: "not in the menu", command: "plugin.gha.logs", menu: pluginsdk.MenuThread, item: "s-a", known: true, code: pageapi.NotFound},
		{name: "the other menu's", command: "plugin.gha.pr-rerun", menu: pluginsdk.MenuThread, item: "s-a", known: true, code: pageapi.NotFound},
		{name: "not registered", command: "plugin.acme.gone", menu: pluginsdk.MenuThread, item: "s-a", code: pageapi.NotFound},
		{name: "checks not known yet", command: "plugin.gha.rerun-failed", menu: pluginsdk.MenuThread, item: "s-a", code: pageapi.Unavailable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				m := menuManager(all...)
				reg := &ranCommands{menuCommands: m.opts.Commands.(menuCommands)}
				m.opts.Commands = reg
				if tt.known {
					m.Menu(tt.menu, tt.item)
					synctest.Wait()
				}
				a := menuAction(t, m, page, MenuItem{Command: tt.command, Menu: tt.menu, Item: tt.item})
				res, err := a.Run(t.Context())
				if tt.code != "" {
					if ReadErrorCode(err) != tt.code || len(reg.ran) > 0 {
						t.Fatalf("err %v (%s), ran %q; want %s and nothing run", err, ReadErrorCode(err), reg.ran, tt.code)
					}
					return
				}
				if err != nil || res.Message != "done: "+tt.command {
					t.Fatalf("%+v, %v", res, err)
				}
				if !slices.Equal(reg.ran, tt.want) {
					t.Errorf("ran %q\nwant %q", reg.ran, tt.want)
				}
				synctest.Wait()
			})
		})
	}
}

// The command's own question is the user's, and the yes runs it for the same item, in its
// context: not the page's.
func TestMenuRunAsksFirst(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := menuManager("plugin.gha.cancel")
		reg := &ranCommands{menuCommands: m.opts.Commands.(menuCommands)}
		m.opts.Commands = reg
		m.Menu(pluginsdk.MenuPR, "o/r#1")
		synctest.Wait()
		page := command.Context{ActiveThreadID: "s-page", Origin: command.OriginPage}
		a := menuAction(t, m, page, MenuItem{Command: "plugin.gha.cancel", Menu: pluginsdk.MenuPR, Item: "o/r#1"})
		res, err := a.Run(t.Context())
		if err != nil || res.Question == nil || res.Question.Message != "Cancel?" || res.Question.confirm.command != "plugin.gha.cancel" {
			t.Fatalf("%+v, %v: want the command's question", res, err)
		}
		res, err = res.Question.Yes.Run(t.Context())
		if err != nil || res.Message != "done: plugin.gha.cancel" {
			t.Fatalf("%+v, %v", res, err)
		}
		if len(reg.ran) != 2 || reg.ran[0] != reg.ran[1] || !strings.Contains(reg.ran[1], "pr=o/r#1 ") || !strings.Contains(reg.ran[1], "ActiveThreadID: ") {
			t.Errorf("ran %q", reg.ran)
		}
		synctest.Wait()
	})
}

// menuAction is plugin.menu.run as a page with uctx asks for it, for it.
func menuAction(t *testing.T, m *Manager, uctx command.Context, it MenuItem) *PageAction {
	t.Helper()
	p := ByMenu(pageapi.NewAction[pageapi.PluginMenuRunArgs, pageapi.None]("plugin.menu.run", pageapi.AnyPage), func(a *pageapi.PluginMenuRunArgs) (MenuItem, error) {
		if a.Command != it.Command {
			t.Errorf("command %q", a.Command)
		}
		return it, nil
	})
	m.providers = map[string]Provider{p.op.Name: p}
	a, err := m.action(p.op, pageCall{args: `{"command":"` + it.Command + `","thread":"x"}`}, actionCaller{context: uctx, window: true})
	if err != nil {
		t.Fatal(err)
	}
	return a
}
