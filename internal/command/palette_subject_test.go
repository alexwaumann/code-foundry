package command_test

import (
	"maps"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// subjectArgs are the args that name what a command acts on, which the palette cannot take as
// typed text: an id the user does not know. A kind that the palette learns to pick is added here
// with its own file (command.PickKind).
var subjectArgs = []string{"project", "workspace", "thread", "worktree"}

// activeWord is what a row gives to mean the active one, which the context has to hold.
const activeWord = "active"

// listedInWindow are the subject args the window asks for from a list of its own, by name
// (gui/frontend/src/palette/liveArgs.ts), for the thread that is in front or picked: the project a
// thread gains, or loses. What it lists is not in front, so the arg has no context to be bound to.
var listedInWindow = map[string]string{
	"thread.project.add":    "project",
	"thread.project.remove": "project",
}

// A command in the palette reaches what it acts on: a required subject arg is picked
// (ArgSpec.Pick), or defaults to what is in front (ArgSpec.Context), and a row that gives the active
// one needs that too. Otherwise the palette offers a row that can only fail: Rename Workspace asked
// for the name and then refused "name the workspace", and Set Workspace Root named the active
// workspace where there was none. Such a command gets a pick or a context for the arg, or is marked
// NoPalette with its reason (palette_test.go). An optional subject arg is left alone: it narrows
// the call or is one of several ways to name it (thread.new's workspace, terminal.new's).
func TestPaletteCommandsReachWhatTheyActOn(t *testing.T) {
	f := newFixture(t)
	for _, l := range f.reg.Declared() {
		for _, c := range l.Calls {
			if c.NoPalette {
				continue
			}
			for _, a := range l.Args {
				if !slices.Contains(subjectArgs, a.Name) || a.Pick != "" || a.Context != command.NoContext {
					continue
				}
				v, given := c.Args[a.Name]
				// What a row gives is the call's, but the active one is the context's.
				if given && v != activeWord || !given && !a.Required {
					continue
				}
				// A row that says when it is offered (Close Thread Tab: with a thread) holds the active one itself.
				if given && offeredWhen(l.Rows, c.Args) || listedInWindow[c.Call] == a.Name {
					continue
				}
				t.Errorf("%s: the palette offers it, but its %s can only be typed as text: give the arg a Pick or a Context, or mark it NoPalette with the reason", c.Call, a.Name)
			}
		}
	}
}

// offeredWhen is whether the row of rows that gives args has a When of its own.
func offeredWhen(rows []command.Row, args map[string]string) bool {
	return slices.ContainsFunc(rows, func(r command.Row) bool { return r.When != nil && maps.Equal(r.Args, args) })
}
