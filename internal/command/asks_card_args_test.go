package command_test

import (
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// cardArg is a value to give an argument, and what else the call needs for that value to count
// (base only with new-worktree).
type cardArg struct {
	value string
	with  map[string]string
}

// Every argument that a thread may give thread.new, thread.edit or workspace.edit changes what
// their card says: the yes carries all of the call out, so the user reads all of it. One that
// need not is in needNot, with the reason. A new argument fails here until it is on the card or
// in that list.
func TestCardsNameEveryArg(t *testing.T) {
	for _, tt := range []struct {
		command string
		setup   func(t *testing.T) (*command.Registry, *userQueue)
		base    map[string]string
		args    map[string]cardArg // a value of its own, where the one of its type does not do
		needNot map[string]string  // why it is not on the card
	}{
		{
			command: "thread.new",
			setup: func(t *testing.T) (*command.Registry, *userQueue) {
				f := newModeFixture(t)
				return f.reg, f.queue
			},
			base: map[string]string{"prompt": "go", "permission": "auto", "worktree": "/w"},
			args: map[string]cardArg{
				"permission":       {value: "accept-edits"},
				"like":             {value: "s-auto"},
				"created-by":       {value: "s-auto"},
				"base":             {value: "dev", with: map[string]string{"new-worktree": "true"}},
				"base-from-origin": {value: "no", with: map[string]string{"new-worktree": "true"}},
				"branch":           {value: "fix/x", with: map[string]string{"new-worktree": "true"}},
				"notify-repeat":    {value: "true", with: map[string]string{"notify": "true"}},
			},
			needNot: map[string]string{
				"key":   "an idempotency key: a call that repeats it starts nothing, and what it started is what the card showed",
				"focus": "whether a window selects the new thread: nothing that the thread does, and a thread that another started is never selected",
			},
		},
		{
			command: "thread.edit",
			setup: func(t *testing.T) (*command.Registry, *userQueue) {
				f := newModeFixture(t)
				return f.reg, f.queue
			},
			base: map[string]string{"thread": "s-sup", "permission": "auto"},
			args: map[string]cardArg{
				"thread":     {value: "s-edits"},
				"permission": {value: "accept-edits"},
			},
		},
		{
			command: "workspace.edit",
			setup: func(t *testing.T) (*command.Registry, *userQueue) {
				reg, q := newRegistry(), &userQueue{}
				ws := listWorkspaces{ws: []*v1.Workspace{{Id: "w-000000000001", Name: "shop"}, {Id: "w-000000000002", Name: "home"}}}
				if err := command.RegisterWorkspace(reg, ws, nil, nil); err != nil {
					t.Fatal(err)
				}
				reg.SetUserQueue(q)
				return reg, q
			},
			base: map[string]string{"workspace": "shop", "remove-project": "r1"},
			args: map[string]cardArg{
				"workspace":      {value: "home"},
				"remove-project": {value: "r2"},
			},
		},
	} {
		t.Run(tt.command, func(t *testing.T) {
			reg, q := tt.setup(t)
			c, ok := reg.Get(tt.command)
			if !ok {
				t.Fatalf("no %s", tt.command)
			}
			card := func(args map[string]string) (string, error) {
				args = maps.Clone(args)
				if _, ok := args["reason"]; !ok {
					args["reason"] = "a reason"
				}
				if _, err := reg.Invoke(t.Context(), byThread("s-sup"), tt.command, args); err != nil {
					return "", err
				}
				a := q.take()
				if a == nil {
					return "", errors.New("nothing was asked")
				}
				return cardText(a), nil
			}
			var names []string
			for _, spec := range c.Args {
				names = append(names, spec.Name)
				if spec.Internal != command.Public {
					continue // only the window, or the answer to a question, gives it
				}
				if _, ok := tt.needNot[spec.Name]; ok {
					continue
				}
				given, ok := tt.args[spec.Name]
				if !ok {
					given = cardArg{value: valueOfType(spec)}
				}
				base := maps.Clone(tt.base)
				maps.Copy(base, given.with)
				without, err := card(base)
				if err != nil {
					t.Fatalf("%s: the call without it: %v", spec.Name, err)
				}
				base[spec.Name] = given.value
				with, err := card(base)
				switch {
				case err != nil:
					t.Errorf("%s=%q: %v", spec.Name, given.value, err)
				case with == without:
					t.Errorf("%s=%q is not on the card of %s: say it there, or put it in needNot with the reason\n%s", spec.Name, given.value, tt.command, with)
				}
			}
			for name := range tt.needNot {
				if !slices.Contains(names, name) {
					t.Errorf("needNot names %s, which %s does not take", name, tt.command)
				}
			}
		})
	}
}

// cardText is all that a card shows of a.
func cardText(a *request.Ask) string {
	return strings.Join([]string{a.Title, a.Summary, a.Command, a.Text, a.Reason, a.Note}, "\n")
}

// valueOfType is a value of spec's type, other than its default.
func valueOfType(spec command.ArgSpec) string {
	switch spec.Type {
	case command.Bool:
		if spec.Default == "true" {
			return "false"
		}
		return "true"
	case command.Path:
		return "/tmp/given-" + spec.Name
	case command.Enum:
		for _, v := range spec.Enum {
			if v != spec.Default {
				return v
			}
		}
	}
	return "given-" + spec.Name
}
