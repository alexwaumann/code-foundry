package plugin

import (
	"context"
	"log/slog"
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
		return ThreadFacts{ID: id}, true
	}
	return ThreadFacts{}, false
}
func (menuFacts) Project(string) (ProjectFacts, bool)      { return ProjectFacts{}, false }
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
		{Name: "pr-rerun", Title: "Rerun Failed Jobs", When: onActions, Args: []pluginsdk.ArgSpec{pr}, Menus: []pageapi.PluginMenu{pluginsdk.MenuPullRequest}},
		{Name: "cancel", Title: "Cancel Run", Confirm: "Cancel?", When: onActions, Args: []pluginsdk.ArgSpec{thread, pr}, Menus: []pageapi.PluginMenu{pluginsdk.MenuThread, pluginsdk.MenuPullRequest}},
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

// menuWords is a menu as "Group: name title[ (unknown)]" lines.
func menuWords(groups []pageapi.PluginMenuGroup) []string {
	out := []string{}
	for _, g := range groups {
		for _, c := range g.Commands {
			w := g.DisplayName + ": " + strings.TrimPrefix(c.Name, "plugin.") + " --" + c.Arg
			if c.Confirm {
				w += " confirm"
			}
			if !c.Available {
				w += " (unknown)"
			}
			out = append(out, w)
		}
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
		{"pull request GitHub Actions checks", pluginsdk.MenuPullRequest, "o/r#1", []string{
			"GitHub Actions: gha.pr-rerun --pr", "GitHub Actions: gha.cancel --pr confirm"}},
		// Not the thread's (s-a's o/r#1) nor anybody's focused one: this one's own checks.
		{"another pull request", pluginsdk.MenuPullRequest, "o/r#2", []string{}},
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
		groups := m.Menu(pluginsdk.MenuThread, "s-a")
		want := []string{"acme tools: acme.ping --thread", "GitHub Actions: gha.rerun-failed --thread (unknown)"}
		if got := menuWords(groups); !slices.Equal(got, want) {
			t.Fatalf("menu = %q\nwant %q", got, want)
		}
		if r := groups[1].Commands[0].Reason; !strings.Contains(r, "waits on a pull request's checks") {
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
