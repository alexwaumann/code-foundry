package command_test

import (
	"context"
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// menuSource answers plugin.menu with one group, and keeps what it was asked.
type menuSource struct {
	menu pageapi.PluginMenu
	item string
}

func (s *menuSource) Menu(menu pageapi.PluginMenu, item string) []pageapi.PluginMenuGroup {
	s.menu, s.item = menu, item
	return []pageapi.PluginMenuGroup{{Plugin: "gha", DisplayName: "GitHub Actions", Commands: []pageapi.PluginMenuCommand{
		{Name: "plugin.gha.rerun", Title: "Rerun Failed Jobs", Arg: "thread", Available: true},
		{Name: "plugin.gha.cancel", Title: "Cancel Run", Confirm: true, Arg: "thread", Reason: "not known yet (checks)"},
	}}}
}

func TestPluginMenu(t *testing.T) {
	tests := []struct {
		name     string
		args     map[string]string
		menu     pageapi.PluginMenu
		item     string
		invalid  bool
		wantText string
	}{
		{name: "thread", args: map[string]string{"thread": "s-0123456789ab"}, menu: "thread", item: "s-0123456789ab",
			wantText: "GitHub Actions\n  plugin.gha.rerun  Rerun Failed Jobs (--thread)\n  plugin.gha.cancel  Cancel Run… (--thread): not available yet, not known yet (checks)"},
		{name: "pull request", args: map[string]string{"repo": "Octo/Repo", "number": "12"}, menu: "pull-request", item: "octo/repo#12"},
		{name: "both", args: map[string]string{"thread": "s-0123456789ab", "repo": "o/r", "number": "1"}, invalid: true},
		{name: "neither", args: map[string]string{}, invalid: true},
		{name: "repo without number", args: map[string]string{"repo": "o/r"}, invalid: true},
		{name: "number without repo", args: map[string]string{"number": "3"}, invalid: true},
		{name: "not a repo", args: map[string]string{"repo": "nope", "number": "3"}, invalid: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			src := &menuSource{}
			reg := newRegistry()
			if err := command.RegisterPluginMenu(reg, src); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "plugin.menu", tt.args)
			if tt.invalid {
				if !errors.Is(err, command.ErrInvalidArgs) || src.item != "" {
					t.Fatalf("wanted an argument error before asking, got %v, item %q", err, src.item)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if src.menu != tt.menu || src.item != tt.item {
				t.Errorf("Menu(%q, %q), want (%q, %q)", src.menu, src.item, tt.menu, tt.item)
			}
			if tt.wantText != "" && res.Message != tt.wantText {
				t.Errorf("message =\n%s\nwant\n%s", res.Message, tt.wantText)
			}
		})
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
