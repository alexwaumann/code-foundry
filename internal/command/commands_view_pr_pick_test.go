package command_test

import (
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// The palette's picks of a pull request to merge or review are offered in the window always, with
// a pull request in front or none, so that the user finds that another can be picked; the window's
// call shows the pick there.
func TestPullRequestPicksAreOfferedAlways(t *testing.T) {
	reg := newRegistry()
	e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	if err := command.RegisterView(reg, command.ViewDeps{Emitter: e}); err != nil {
		t.Fatal(err)
	}
	call := func(name string, ctx command.Context) (command.Call, bool) {
		for _, l := range reg.List(ctx, true) {
			for _, c := range l.Calls {
				if c.Call == name {
					return c, true
				}
			}
		}
		return command.Call{}, false
	}
	for _, tt := range []struct{ name, title string }{
		{command.ViewPullRequestMergePick, "Merge Pull Request…"},
		{command.ViewPullRequestReviewPick, "Review Pull Request…"},
	} {
		for _, ctx := range []command.Context{
			{Window: true, ActiveView: "projects"},
			{Window: true, ActiveView: "prs", ActivePullRequest: "o/r#142"},
			{Window: true, ActiveView: "thread", ActiveThreadID: "s1"},
		} {
			c, ok := call(tt.name, ctx)
			if !ok || c.Title != tt.title || !c.Available || c.NoPalette || c.Category != "Pull Request" {
				t.Errorf("%s in %+v: listed %v as %+v, want %q offered in the palette", tt.name, ctx, ok, c, tt.title)
			}
		}
		if _, err := reg.Invoke(t.Context(), command.Context{Window: true, ActiveView: "projects"}, tt.name, nil); err != nil {
			t.Fatal(err)
		}
		in := e.Intents()
		if len(in) == 0 || in[len(in)-1].GetShowView().GetName() != tt.name {
			t.Errorf("%s: intents %v, want ShowView %s", tt.name, in, tt.name)
		}
		// Not the CLI's or a thread's: the pick is in the window's palette.
		_, err := reg.Invoke(t.Context(), command.Context{Origin: command.OriginCLI}, tt.name, nil)
		if !errors.As(err, new(*command.AbsentError)) {
			t.Errorf("%s from the CLI: %v, want it refused as the app's own", tt.name, err)
		}
	}
}
