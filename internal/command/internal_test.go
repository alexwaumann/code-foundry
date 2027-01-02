package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// internalCommands and internalArgs are what only the app's window, agent search or an answer
// to a question has. To make something internal takes it from the scripts, pages, plugins and
// agents that use it, so it is a decision: a name goes in here with it.
var (
	internalCommands = []string{
		"backdrop.import", "backdrop.list", "backdrop.read", "backdrop.remove",
		"composer.draft.clear", "composer.draft.discard", "composer.draft.label", "composer.draft.open", "composer.draft.start", "composer.history", "composer.take",
		"dialog.answered",
		"dictation.allow", "dictation.hold-key", "dictation.learn", "dictation.paste-last", "dictation.recent.open", "dictation.toggle",
		"ember.followup.act", "ember.followup.answer", "ember.followup.list", "ember.followup.propose",
		"ember.memory.add", "ember.memory.edit", "ember.memory.list", "ember.memory.remove", "ember.recall",
		"ember.request.add", "ember.request.get", "ember.request.link", "ember.request.list", "ember.request.messages",
		"ember.reset.apply", "ember.reset.prepare",
		"ember.task.add", "ember.task.done", "ember.task.edit", "ember.task.start", "ember.task.version", "ember.task.version.file", "ember.task.versions",
		"file.directories", "file.infer", "file.picked", "file.show", "file.unsaved", "file.viewable", "git.branch.restore", "layout.window", "notification.act", "notification.seen", "notification.toast.answer",
		"page.find", "page.find.next", "page.find.previous", "page.update.dismiss", "palette.open", "pr.branches", "pr.comment.pick", "pr.merge.pick", "pr.request-review.pick", "pr.review.pick",
		"project.inspect", "project.publish-owners", "project.restore", "repo.get", "repo.search",
		"search.record", "search.report", "search.seen", "terminal.cycle", "terminal.detach-companion", "theme.report",
		"thread.agent.up", "thread.commands.builtin", "thread.diff", "thread.find", "thread.find.next", "thread.find.previous", "thread.info",
		"thread.message.resend", "thread.placement", "thread.pr.link.pick", "thread.request", "thread.setup.discard", "thread.snooze-options", "view.back", "view.find", "view.forward",
		"workspace.restore", "worktree.cleanable", "worktree.detail",
	}
	internalArgs = []string{
		// --dialog and --window: the dialog that an action's own run ends, and the window it is open in.
		"action.add --dialog", "action.add --window", "action.edit --dialog", "action.edit --window",
		"app.restart --asked-unsaved", "daemon.stop --asked-unsaved",
		"page.export --replaces", "pane.close --next",
		"pane.focus --to", "pane.move --to",
		"plugin.act --asked", "plugin.act --instance", "plugin.enable --consent-digest", "plugin.install --consent-digest", "plugin.update --asked-offers",
		"pr.comment --dialog", "pr.comment --window", "pr.merge --auto", "pr.merge --dialog", "pr.merge --window", "pr.review --dialog", "pr.review --window",
		"project.delete --untouched", "project.locate --dialog", "project.locate --window", "project.publish --dialog", "project.publish --window",
		"skill.install --asked-entry", "skill.setup --asked-setup", "skill.update --asked-offers",
		"space.remove --dialog", "space.remove --window",
		"tab.close --next", "terminal.quick --height", "thread.archive --next",
		"thread.move --dialog", "thread.move --window",
		"thread.new --background-setup", "thread.new --compose", "thread.new --composer-prompt", "thread.new --draft-json",
		"thread.next --dismissed", "thread.next --window", "thread.open --from", "thread.pr.link --dialog", "thread.pr.link --window", "thread.remove --next", "thread.send --composer-text",
		"thread.snooze --dialog", "thread.snooze --next", "thread.snooze --window", "thread.unsubscribe --shown-digest",
		"workspace.edit --dialog", "workspace.edit --window", "workspace.new --dialog", "workspace.new --window",
		"worktree.cleanup --dialog", "worktree.cleanup --window", "worktree.delete --dialog", "worktree.delete --window",
	}
)

func TestInternalIsTheList(t *testing.T) {
	f := newFixture(t)
	var cmds, args []string
	public := map[string]command.Listed{}
	for _, c := range f.reg.List(command.Context{}, true) {
		public[c.Name] = c
	}
	for _, c := range f.reg.Declared() {
		if c.Internal != command.Public {
			cmds = append(cmds, c.Name)
			if _, listed := public[c.Name]; listed {
				t.Errorf("%s is internal and listed", c.Name)
			}
			continue
		}
		for _, a := range c.Args {
			if a.Internal == command.Public {
				continue
			}
			args = append(args, c.Name+" --"+a.Name)
			if slices.ContainsFunc(public[c.Name].Args, func(b command.ArgSpec) bool { return b.Name == a.Name }) {
				t.Errorf("%s --%s is internal and listed", c.Name, a.Name)
			}
		}
	}
	slices.Sort(cmds)
	slices.Sort(args)
	if !slices.Equal(cmds, internalCommands) {
		t.Errorf("internal commands:\n got %q\nwant %q", cmds, internalCommands)
	}
	if !slices.Equal(args, internalArgs) {
		t.Errorf("internal args:\n got %q\nwant %q", args, internalArgs)
	}
}

// Who a caller is comes from its credential: what it says of its view, its thread or its origin
// makes it no window.
func TestInternalByCaller(t *testing.T) {
	reg := command.NewRegistry()
	ran := map[string]string{}
	run := func(name string) func(context.Context, command.Context, command.Args) (command.Result, error) {
		return func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
			ran[name] = a.String("text")
			return command.Result{}, nil
		}
	}
	if err := reg.RegisterAll(
		command.Command{Name: "x.window", Title: "W", Category: "X", Internal: command.ForWindow, Run: run("x.window")},
		command.Command{Name: "x.search", Title: "S", Category: "X", Internal: command.ForSearch, Run: run("x.search")},
		command.Command{Name: "x.open", Title: "O", Category: "X", Run: run("x.open"),
			Args: []command.ArgSpec{{Name: "id", Type: command.String}, {Name: "text", Type: command.String, Internal: command.ForWindow}}},
	); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name           string
		ctx            command.Context
		window, search bool
	}{
		{"the window", command.Context{Window: true, ActiveView: "thread"}, true, false},
		{"the window for a page", command.Context{Window: true, ActiveView: "thread", Origin: command.OriginPage}, false, false},
		{"the window for a plugin", command.Context{Window: true, ActiveView: "thread", Origin: command.OriginPlugin}, false, false},
		{"the window's credential on the command line", command.Context{Window: true, Origin: command.OriginCLI}, false, false},
		{"the user's CLI", command.Context{Origin: command.OriginCLI}, false, false},
		{"a caller that says it is the window", command.Context{ActiveView: "thread"}, false, false},
		{"a thread that says so", command.Context{Thread: "s-1", ActiveView: "thread"}, false, false},
		{"an agent search", command.Context{Search: "q-1", Origin: command.OriginCLI}, false, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			listed := map[string][]string{}
			for _, c := range reg.List(tt.ctx, true) {
				listed[c.Name] = []string{}
				for _, a := range c.Args {
					listed[c.Name] = append(listed[c.Name], a.Name)
				}
			}
			for name, may := range map[string]bool{"x.window": tt.window, "x.search": tt.search} {
				if _, ok := listed[name]; ok != may {
					t.Errorf("%s listed %v, want %v", name, ok, may)
				}
				_, err := reg.Invoke(t.Context(), tt.ctx, name, nil)
				if absent, ok := errors.AsType[*command.AbsentError](err); ok == may || !may && absent.Why != reg.WhyAbsent(name) {
					t.Errorf("%s: %v, want it to run: %v", name, err, may)
				}
			}
			if got := slices.Contains(listed["x.open"], "text"); got != tt.window {
				t.Errorf("--text listed %v, want %v", got, tt.window)
			}
			_, err := reg.Invoke(t.Context(), tt.ctx, "x.open", map[string]string{"text": "a"})
			if tt.window && err != nil || !tt.window && !errors.Is(err, command.ErrInvalidArgs) {
				t.Errorf("--text: %v, want it to pass: %v", err, tt.window)
			}
		})
	}
	if ran["x.open"] != "a" || reg.WhyAbsent("x.open") != "" {
		t.Errorf("ran %v", ran)
	}
}

// What a question was about comes back with its answer, and only from there: a value that a
// caller makes, or that belongs to another command, is refused.
func TestInternalAnswer(t *testing.T) {
	reg := command.NewRegistry()
	var seen []string
	asks := func(name string) command.Command {
		return command.Command{Name: name, Title: "A", Category: "X", Confirm: "Do {what}?", BindConfirm: "shown",
			Args: []command.ArgSpec{{Name: "what", Type: command.String}, {Name: "shown", Type: command.String, Internal: command.ForQuestion}},
			Run: func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
				seen = append(seen, a.String("shown"))
				return command.Result{}, nil
			}}
	}
	if err := reg.RegisterAll(asks("x.a"), asks("x.b")); err != nil {
		t.Fatal(err)
	}
	ask := func(name string) string {
		_, err := reg.Invoke(t.Context(), inWindow, name, map[string]string{"what": "it"})
		q, ok := errors.AsType[*command.ConfirmError](err)
		if !ok {
			t.Fatal(err)
		}
		return q.Bind["shown"]
	}
	a, b := ask("x.a"), ask("x.b")
	digest := command.ConfirmDigest("Do it?")
	for _, tt := range []struct {
		name, shown string
		ok          bool
	}{
		{"handed out", a, true},
		{"another command's", b, false},
		{"made up", digest, false},
		{"changed", strings.Replace(a, a[:4], "0000", 1), false},
		{"empty", "", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			seen = nil
			_, err := reg.Invoke(t.Context(), inWindow, "x.a", map[string]string{"what": "it", "shown": tt.shown}, command.Confirmed(true))
			if tt.ok && (err != nil || !slices.Equal(seen, []string{digest})) {
				t.Errorf("err %v, ran with %q, want %q", err, seen, digest)
			}
			if !tt.ok && (!errors.Is(err, command.ErrInvalidArgs) || len(seen) > 0) {
				t.Errorf("err %v, ran with %q, want it refused", err, seen)
			}
		})
	}
}

func TestInternalMarksThatCannotWork(t *testing.T) {
	arg := func(a command.ArgSpec) command.Command { return command.Command{Args: []command.ArgSpec{a}} }
	for name, c := range map[string]command.Command{
		"a command for a question":    {Internal: command.ForQuestion},
		"an arg for search":           arg(command.ArgSpec{Name: "a", Type: command.String, Internal: command.ForSearch}),
		"a positional internal arg":   arg(command.ArgSpec{Name: "a", Type: command.String, Positional: true, Internal: command.ForWindow}),
		"a required internal arg":     arg(command.ArgSpec{Name: "a", Type: command.String, Required: true, Internal: command.ForWindow}),
		"a question's arg, a number":  arg(command.ArgSpec{Name: "a", Type: command.Int, Internal: command.ForQuestion}),
		"a question's arg, a default": arg(command.ArgSpec{Name: "a", Type: command.String, Default: "x", Internal: command.ForQuestion}),
	} {
		t.Run(name, func(t *testing.T) {
			c.Name, c.Title, c.Category = "x.thing", "X", "X"
			c.Run = func(context.Context, command.Context, command.Args) (command.Result, error) {
				return command.Result{}, nil
			}
			if err := command.NewRegistry().Register(c); err == nil {
				t.Error("it was registered")
			}
		})
	}
}
