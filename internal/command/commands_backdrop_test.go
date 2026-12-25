package command_test

import (
	"context"
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// pictures is a BackdropBackend that keeps what it was asked.
type pictures struct{ imported, removed []string }

func (p *pictures) ImportBackdrop(_ context.Context, path string) (pageapi.Backdrop, error) {
	p.imported = append(p.imported, path)
	return pageapi.Backdrop{Name: "b.png"}, nil
}

func (p *pictures) RemoveBackdrop(_ context.Context, name string) error {
	p.removed = append(p.removed, name)
	return nil
}

// The names that took the place of the window's own RPCs answer its credential alone, as those
// RPCs answered nobody but the window and the user's terminal: a thread, sandboxed or not, a page
// and a plugin are refused in the same words, whatever view or origin they claim.
func TestTheWindowsOwnNames(t *testing.T) {
	reg := command.NewRegistry()
	p := &pictures{}
	if err := all.Register(reg, all.Deps{Data: pageData(t, pageoptest.Deps()), Backdrops: p, Emitter: &commandtest.Emitter{}}); err != nil {
		t.Fatal(err)
	}
	calls := []struct {
		name string
		args map[string]string
	}{
		{"backdrop.import", map[string]string{"path": "/Users/me/a.png"}},
		{"backdrop.remove", map[string]string{"name": "b.png"}},
		{"backdrop.list", nil},
		{"file.directories", map[string]string{"path": "/Users/me"}},
		{"thread.placement", map[string]string{"project": "p-1"}},
		{"repo.search", map[string]string{"query": "x"}},
	}
	callers := map[string]command.Context{
		"the user's terminal":                         {Origin: command.OriginCLI},
		"the window's credential on the command line": {Window: true, Origin: command.OriginCLI},
		"a thread":                            command.Context{Origin: command.OriginCLI}.ByAgent("s-1"),
		"a thread that says it is the window": command.Context{ActiveView: "settings"}.ByAgent("s-1"),
		"a sandboxed thread":                  command.Context{Origin: command.OriginCLI, ActiveThreadID: "s-sandboxed"}.ByAgent("s-sandboxed"),
		"a caller that says it is the window": {ActiveView: "settings"},
		"a page":                              {Window: true, Origin: command.OriginPage, ActiveView: "thread", ActiveThreadID: "s-1"},
		"a plugin":                            {Window: true, Origin: command.OriginPlugin, ActiveView: "thread"},
	}
	for who, ctx := range callers {
		t.Run(who, func(t *testing.T) {
			for _, c := range calls {
				_, err := reg.Invoke(t.Context(), ctx, c.name, c.args)
				absent, ok := errors.AsType[*command.AbsentError](err)
				if !ok || absent.Why != c.name+" is the app's own: only its window runs it" {
					t.Errorf("%s: %v, want it refused as the app's own", c.name, err)
				}
			}
		})
	}
	if len(p.imported)+len(p.removed) > 0 {
		t.Fatalf("ran for a caller that is not the window: %v %v", p.imported, p.removed)
	}
	window := command.Context{Window: true, ActiveView: "settings"}
	for _, c := range calls {
		// What answers is the name's own business: there is no folder or project here.
		if _, err := reg.Invoke(t.Context(), window, c.name, c.args); errors.As(err, new(*command.AbsentError)) {
			t.Errorf("%s from the window: %v", c.name, err)
		}
	}
	if len(p.imported) != 1 || len(p.removed) != 1 {
		t.Errorf("the window's calls: %v %v", p.imported, p.removed)
	}
}
