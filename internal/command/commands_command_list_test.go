package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// menuItems is what the read command.list gives for a menu in these tests.
var menuItems = pageapi.Commands{Items: []pageapi.Command{
	{Name: "plugin.gha.rerun", Title: "Rerun Failed Jobs", Kind: "action", Category: "GitHub Actions", Plugin: "gha", Arg: "thread"},
	{Name: "plugin.gha.cancel", Title: "Cancel Run", Kind: "action", Category: "GitHub Actions", Confirm: true, Plugin: "gha", Arg: "thread", Unavailable: "not known yet (checks)"},
}}

// command.list --menu prints what the read gives for the menu's item, by plugin.
func TestCommandListMenu(t *testing.T) {
	for _, tt := range []struct {
		name     string
		args     map[string]string
		read     string
		wantText string
	}{
		{name: "thread", args: map[string]string{"menu": "thread", "thread": "s-0123456789ab"}, read: `{"menu":"thread","thread":"s-0123456789ab"}`,
			wantText: "GitHub Actions\n  plugin.gha.rerun  Rerun Failed Jobs (--thread)\n  plugin.gha.cancel  Cancel Run… (--thread): not available yet, not known yet (checks)"},
		{name: "pull request", args: map[string]string{"menu": "pr", "repo": "Octo/Repo", "number": "12"}, read: `{"menu":"pr","number":12,"repo":"Octo/Repo"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			if err := command.RegisterCommandList(reg); err != nil {
				t.Fatal(err)
			}
			c := changingData(reg, "command.list", func(int) any { return menuItems })
			res, err := reg.Invoke(context.Background(), command.Context{}, "command.list", tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if asked := c.Asked(); len(asked) != 1 || asked[0].ArgsJSON != tt.read {
				t.Errorf("read %+v, want command.list with %s", asked, tt.read)
			}
			readOnce(t, c, res, "GitHub Actions")
			if tt.wantText != "" && res.Message != tt.wantText {
				t.Errorf("message =\n%s\nwant\n%s", res.Message, tt.wantText)
			}
		})
	}
}

// command.list is a line for each command unless one is named, in full; what is internal only
// with --all, marked. It reads the registry through the page operations, as the daemon does.
func TestCommandList(t *testing.T) {
	reg := newRegistry()
	run := func(context.Context, command.Context, command.Args) (command.Result, error) {
		return command.Result{}, nil
	}
	for _, c := range []command.Command{
		{Name: "a.do", Title: "Do A", Category: "A", Run: run, JSON: command.NoJSON, Confirm: "Do A?", Description: "Does A.",
			Args: []command.ArgSpec{{Name: "force", Type: command.Bool, Description: "Even if"}, {Name: "id", Type: command.String, Required: true, Positional: true, Description: "Which"},
				{Name: "how", Type: command.Enum, Enum: []string{"fast", "slow"}, Default: "fast"}}},
		{Name: "a.window", Title: "Window A", Category: "A", Run: run, Internal: command.ForWindow, JSON: command.NoJSON},
	} {
		if err := reg.Register(c); err != nil {
			t.Fatal(err)
		}
	}
	if err := command.RegisterCommandList(reg); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterRead(reg, "git.branch.list"); err != nil {
		t.Fatal(err)
	}
	pd := pageoptest.Deps()
	pd.Commands = reg
	reg.SetData(pageData(t, pd))
	for _, tt := range []struct {
		args map[string]string
		want string
	}{
		{nil, "1 action and 2 reads (R: a read, W: --watch follows it). One in full: code-foundry command list <name>.\n" +
			"a.do               Do A\n" +
			"command.list    RW List Commands\n" +
			"git.branch.list RW List Branches"},
		{map[string]string{"kind": "read"}, "2 reads (W: --watch follows it). One in full: code-foundry command list <name>.\n" +
			"command.list    RW List Commands\n" +
			"git.branch.list RW List Branches"},
		{map[string]string{"kind": "action", "all": "true"}, "2 actions. One in full: code-foundry command list <name>.\n" +
			"a.do        Do A\n" +
			"a.window    Window A (internal: window)"},
		{map[string]string{"command": "a.do"}, "a.do: Do A (an action, in A)\nDoes A.\n" +
			"Who may call it: anybody: the window, the user's terminal, threads, pages and plugins. It asks first, as before something is deleted: --yes answers.\n" +
			"Arguments:\n" +
			"  --id <string> (or as a word, required): Which\n" +
			"  --force: Even if\n" +
			"  --how fast|slow (default fast)"},
		{map[string]string{"command": "a.window"}, "a.window: Window A (an action, in A)\nWho may call it: only the app's window."},
	} {
		res, err := reg.Invoke(t.Context(), command.Context{}, "command.list", tt.args)
		if err != nil {
			t.Fatalf("%v: %v", tt.args, err)
		}
		if res.Message != tt.want {
			t.Errorf("%v:\n%s\nwant\n%s", tt.args, res.Message, tt.want)
		}
	}
	res, err := reg.Invoke(t.Context(), command.Context{}, "command.list", map[string]string{"command": "command.list"})
	if err != nil || !strings.Contains(res.Message, "Fields of --json (--select): items, items.name,") {
		t.Errorf("command.list's own fields: %v\n%s", err, res.Message)
	}
}

func TestPullRequestRef(t *testing.T) {
	tests := []struct {
		in, want string
	}{
		{"octo/repo#12", "octo/repo#12"},
		{" Octo/Repo#12 ", "octo/repo#12"},
		{"https://github.com/Octo/repo/pull/7", "octo/repo#7"},
		{"https://github.com/octo/repo/pull/7/", "octo/repo#7"},
		{"octo/repo#0", ""},
		{"octo/repo#-1", ""},
		{"octo/repo", ""},
		{"#12", ""},
		{"octo#12", ""},
		{"o/r#99999999999", ""},
		{"https://example.com/o/r/pull/1", ""},
	}
	for _, tt := range tests {
		got, err := command.NormalizePullRequestRef(tt.in)
		if tt.want == "" {
			if err == nil {
				t.Errorf("NormalizePullRequestRef(%q) = %q, want an error", tt.in, got)
			}
			continue
		}
		if err != nil || got != tt.want {
			t.Errorf("NormalizePullRequestRef(%q) = %q, %v; want %q", tt.in, got, err, tt.want)
		}
	}
}

// A pull request arg defaults from the context and stands in for it when given, spelled as
// PullRequestRef has it; one that is no pull request is refused.
func TestPullRequestContextArg(t *testing.T) {
	var seen, seenCtx string
	reg := newRegistry()
	err := reg.Register(command.Command{
		Name: "plugin.x.pr", Title: "PR", Category: "X",
		Args: []command.ArgSpec{{Name: "pr", Type: command.String, Context: command.ContextPullRequest}},
		When: func(c command.Context) bool { return c.ActivePullRequest != "" },
		Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
			seen, seenCtx = a.String("pr"), c.ActivePullRequest
			return command.Result{}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{}, "plugin.x.pr", map[string]string{"pr": "O/R#3"}); err != nil {
		t.Fatal(err)
	}
	if seen != "o/r#3" || seenCtx != "o/r#3" {
		t.Errorf("given: arg %q, context %q", seen, seenCtx)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{ActivePullRequest: "o/r#4"}, "plugin.x.pr", nil); err != nil || seen != "o/r#4" {
		t.Errorf("from the context: %q, %v", seen, err)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{}, "plugin.x.pr", map[string]string{"pr": "o/r"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("not a pull request: %v", err)
	}
}
