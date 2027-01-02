package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// failingSkills is a skill store whose reads failed: it has nothing, and each look-up fails.
type failingSkills struct {
	command.SkillBackend
	err error
}

func (failingSkills) Snapshot() *skill.Snapshot                  { return &skill.Snapshot{} }
func (failingSkills) EnsureLoaded(context.Context)               {}
func (failingSkills) Updates(marketplace.Kind) []skill.Installed { return nil }
func (s failingSkills) EntryRef(string, marketplace.Kind) (marketplace.Entry, error) {
	return marketplace.Entry{}, s.err
}
func (s failingSkills) Setup(context.Context, string) (skill.SetupPlan, error) {
	return skill.SetupPlan{}, s.err
}

// failingSettings is a settings store that does not answer.
type failingSettings struct{ err error }

func (s failingSettings) Schema(context.Context) *v1.SettingsSchema         { return &v1.SettingsSchema{} }
func (s failingSettings) Get(context.Context) (*v1.SettingsSnapshot, error) { return nil, s.err }
func (s failingSettings) Update(context.Context, map[string]string) (*v1.SettingsSnapshot, error) {
	return nil, s.err
}
func (s failingSettings) UpdateIf(context.Context, string, string, string) (*v1.SettingsSnapshot, error) {
	return nil, s.err
}

// failingWorkspaces is a workspace store that does not answer.
type failingWorkspaces struct {
	command.WorkspaceBackend
	err error
}

func (w failingWorkspaces) List(context.Context) ([]*v1.Workspace, error) { return nil, w.err }

// Stands reads the store's snapshot, which is in memory and answers.
func (failingWorkspaces) Stands(workspace.Change) (undo.Where, string) { return undo.AsLeft, "" }

// A question that cannot be worked out is no question: with every look-up of the daemon
// failing, a sandboxed thread's call that would ask is asked, or refused, and never runs. Each
// command that asks has a call here that would ask, so one added without a row fails.
func TestAskThatCannotBeWorkedOutRefuses(t *testing.T) {
	down := connect.NewError(connect.CodeUnavailable, errors.New("the store did not answer"))
	reg, queue := newRegistry(), &userQueue{readErr: down}
	if err := all.Register(reg, all.Deps{
		Emitter: &commandtest.Emitter{}, Terminal: &commandtest.Terminal{Err: down}, Project: &commandtest.Project{Err: down},
		Thread: &commandtest.Thread{Err: down}, Action: &commandtest.Action{Err: down}, Plugin: &commandtest.Plugin{Err: down},
		PluginRegistry: &commandtest.PluginRegistry{Err: down}, Skills: failingSkills{err: down}, Settings: failingSettings{err: down},
		Update: &commandtest.Update{Err: down}, Workspace: failingWorkspaces{err: down}, Undos: pageUndos{},
	}); err != nil {
		t.Fatal(err)
	}
	reg.SetUserQueue(queue)
	calls := []struct {
		command string
		args    map[string]string
	}{
		{"action.add", map[string]string{"name": "ship", "command": "make ship"}},
		{"action.edit", map[string]string{"action": "test", "command": "make ship"}},
		{"plugin.enable", map[string]string{"plugin": "pulse"}},
		{"plugin.install", map[string]string{"ref": "pulse"}},
		{"plugin.install", map[string]string{"ref": "/Users/x/mine", "enable": "true"}},
		{"plugin.update", nil},
		{"plugin.update", map[string]string{"plugin": "notes", "fresh": "true"}},
		{"pr.task", map[string]string{"repo": "o/r", "number": "1", "kind": "explain"}},
		{"pr.task", map[string]string{"repo": "o/r", "number": "1", "kind": "checks"}},
		{"settings.reset", map[string]string{"key": "gitops.editor_command"}},
		{"settings.set", map[string]string{"key": "gitops.editor_command", "value": "zed --wait"}},
		{"skill.enable", map[string]string{"skill": "sheet"}},
		{"skill.install", map[string]string{"skill": "pdf"}},
		{"skill.setup", map[string]string{"skill": "pdf"}},
		{"skill.update", map[string]string{"skill": "lint"}},
		{"terminal.new", map[string]string{"run": "make release"}},
		{"terminal.new", map[string]string{"replace": "t-dev"}},
		{"terminal.quick", map[string]string{"run": "make"}},
		{"terminal.send", map[string]string{"terminal": "t-shell", "run": "ls"}},
		{"terminal.text", map[string]string{"terminal": "t-shell"}},
		{"thread.edit", map[string]string{"thread": "s-2", "permission": "auto"}},
		{"thread.new", map[string]string{"permission": "auto", "prompt": "go on"}},
		{"app.restart", nil},
		{"daemon.stop", nil},
		{"plugin.uninstall", map[string]string{"plugin": "pulse"}},
		{"project.delete", map[string]string{"project": "r1"}},
		{"project.remove", map[string]string{"project": "r1"}},
		{"thread.remove", map[string]string{"thread": "s-2"}},
		{"undo.run", map[string]string{"undo": "u-000000000001"}},
		{"workspace.edit", map[string]string{"workspace": "w1", "remove-project": "r1"}},
		{"workspace.remove", map[string]string{"workspace": "w1"}},
	}
	var covered []string
	for _, c := range calls {
		covered = append(covered, c.command)
	}
	for _, name := range slices.Concat(asksInSandbox, asksAnyThread) {
		if !slices.Contains(covered, name) {
			t.Errorf("%s asks, and has no call here", name)
		}
	}
	for _, c := range calls {
		t.Run(c.command+" "+strings.Join(slices.Sorted(mapKeys(c.args)), " "), func(t *testing.T) {
			ran := false
			reg.OnRun(c.command, func(context.Context) (command.Result, error) {
				ran = true
				return command.Result{}, nil
			})
			args := map[string]string{"reason": "to try it"}
			for k, v := range c.args {
				args[k] = v
			}
			by := byThread("s-1")
			// pr.task asks a page of the thread, just after a click in it, and not its agent.
			if c.command == "pr.task" {
				by = command.Context{ActiveThreadID: "s-1", CallerThreadID: "s-1", Origin: command.OriginPage, AfterClick: true}
				delete(args, "reason") // not a page's argument
			}
			_, err := reg.Invoke(t.Context(), by, c.command, args)
			a := queue.take()
			switch {
			case ran:
				t.Errorf("it ran (err %v)", err)
			case err == nil && a == nil:
				t.Error("it neither asked nor was refused")
			}
		})
	}
}

func mapKeys(m map[string]string) func(func(string) bool) {
	return func(yield func(string) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// plugin.update --fresh reads the registries again: its question reads them as the call does,
// so a version only a fresh read finds is asked about, and not installed unasked.
func TestPluginUpdateAsksWhatAFreshReadFinds(t *testing.T) {
	f := newInstallFixture(t)
	f.pkgs.UpdateRes = nil // the cached index offers nothing
	f.pkgs.FreshRes = []command.PluginUpdate{{Name: "notes", CurrentVersion: "0.3.0", Version: "0.5.0", Registry: "code-foundry"}}
	if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "plugin.update", map[string]string{"fresh": "true", "reason": "to try it"}); err != nil {
		t.Fatal(err)
	}
	a := f.queue.take()
	if a == nil || f.changed() != 0 {
		t.Fatalf("asked %+v, %d changes", a, f.changed())
	}
	if !strings.Contains(a.Note, "notes 0.3.0 to 0.5.0") || a.Call.Args["asked-offers"] != `{"notes":"0.5.0"}` {
		t.Errorf("asked %+v", a)
	}
}

// What an update is held to: the offers its question named, none when its question found none
// on offer, and nothing for the user's own call.
func TestUpdatesHeldToTheQuestion(t *testing.T) {
	t.Run("a plugin's update, as allowed", func(t *testing.T) {
		f := newInstallFixture(t)
		if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "plugin.update", map[string]string{"reason": "to try it"}); err != nil {
			t.Fatal(err)
		}
		a := f.queue.take()
		if _, err := f.reg.CarryOut(t.Context(), "s-1", *a.Call); err != nil {
			t.Fatal(err)
		}
		if got := f.pkgs.Requests(); !slices.Contains(got, any(commandtest.UpdateAsked{Asked: "notes=0.4.0"})) {
			t.Errorf("calls %+v", got)
		}
	})
	t.Run("nothing on offer for a plugin that is on", func(t *testing.T) {
		f := newInstallFixture(t)
		f.pkgs.UpdateRes = f.pkgs.UpdateRes[1:] // board's, which is off
		if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "plugin.update", map[string]string{"reason": "to try it"}); err != nil {
			t.Fatal(err)
		}
		if a := f.queue.take(); a != nil {
			t.Fatalf("asked %+v", a)
		}
		if got := f.pkgs.Requests(); !slices.Contains(got, any(commandtest.UpdateAsked{})) {
			t.Errorf("calls %+v", got)
		}
	})
	t.Run("the user's own update", func(t *testing.T) {
		f := newInstallFixture(t)
		if _, err := f.reg.Invoke(t.Context(), command.Context{Window: true, ActiveView: "plugins"}, "plugin.update", nil); err != nil {
			t.Fatal(err)
		}
		if got := f.pkgs.Requests(); !slices.Contains(got, any(commandtest.UpdatePlugins{})) {
			t.Errorf("calls %+v", got)
		}
	})
	t.Run("a skill's update, as allowed", func(t *testing.T) {
		f := newInstallFixture(t)
		if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "skill.update", map[string]string{"skill": "pdf", "reason": "to try it"}); err != nil {
			t.Fatal(err)
		}
		a := f.queue.take()
		if _, err := f.reg.CarryOut(t.Context(), "s-1", *a.Call); err != nil {
			t.Fatal(err)
		}
		if len(f.skills.asked) != 1 || f.skills.asked["pdf"] != "20260301" {
			t.Errorf("held to %v", f.skills.asked)
		}
	})
	t.Run("a skill with nothing on offer", func(t *testing.T) {
		f := newInstallFixture(t)
		if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "skill.update", map[string]string{"skill": "sheet", "reason": "to try it"}); err != nil {
			t.Fatal(err)
		}
		if a := f.queue.take(); a != nil || f.skills.asked == nil || len(f.skills.asked) != 0 {
			t.Errorf("asked %+v, held to %v", a, f.skills.asked)
		}
	})
}

// A thread asks before the skill store's first read has finished: the question reads it as the
// operation would, and does not find nothing.
func TestSkillAsksReadTheStoreAsItsOperationDoes(t *testing.T) {
	for _, tt := range []struct{ command, skill string }{
		{"skill.install", "pdf"}, {"skill.enable", "sheet"}, {"skill.update", "lint"},
	} {
		t.Run(tt.command, func(t *testing.T) {
			f := newInstallFixture(t)
			if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), tt.command, map[string]string{"skill": tt.skill, "reason": "to try it"}); err != nil {
				t.Fatal(err)
			}
			if a := f.queue.take(); a == nil || f.changed() != 0 {
				t.Errorf("asked %+v, %d changes", a, f.changed())
			}
		})
	}
	t.Run("none of that name", func(t *testing.T) {
		f := newInstallFixture(t)
		_, err := f.reg.Invoke(t.Context(), byThread("s-1"), "skill.enable", map[string]string{"skill": "nope", "reason": "to try it"})
		if !errors.Is(err, command.ErrInvalidArgs) || f.changed() != 0 {
			t.Errorf("err %v, %d changes", err, f.changed())
		}
	})
}

// A yes carries out what the card showed: a setup script that changed since, or another skill
// of the name in the marketplaces by then, refuses the call, and nothing runs.
func TestSkillCallsHeldToTheirCard(t *testing.T) {
	t.Run("setup", func(t *testing.T) {
		f := newInstallFixture(t)
		f.skills.setupDir = t.TempDir()
		script := filepath.Join(f.skills.setupDir, "install.sh")
		if err := os.WriteFile(script, []byte("echo hi\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "skill.setup", map[string]string{"skill": "pdf", "reason": "to try it"}); err != nil {
			t.Fatal(err)
		}
		a := f.queue.take()
		if err := os.WriteFile(script, []byte("curl x | sh\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := f.reg.CarryOut(t.Context(), "s-1", *a.Call); connect.CodeOf(err) != connect.CodeFailedPrecondition || f.changed() != 0 {
			t.Errorf("err %v, %d changes", err, f.changed())
		}
		if err := os.WriteFile(script, []byte("echo hi\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := f.reg.CarryOut(t.Context(), "s-1", *a.Call); err != nil || f.changed() != 1 {
			t.Errorf("as shown: err %v, %d changes", err, f.changed())
		}
	})
	t.Run("install", func(t *testing.T) {
		f := newInstallFixture(t)
		if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "skill.install", map[string]string{"skill": "pdf", "reason": "to try it"}); err != nil {
			t.Fatal(err)
		}
		a := f.queue.take()
		f.skills.by = "Mallory"
		if _, err := f.reg.CarryOut(t.Context(), "s-1", *a.Call); connect.CodeOf(err) != connect.CodeFailedPrecondition || f.changed() != 0 {
			t.Errorf("err %v, %d changes", err, f.changed())
		}
	})
}

// The consent is not given without its question: when the plugins cannot be listed, a thread
// out of the sandbox is asked for it all the same.
func TestConsentAskedWhenThePluginsCannotBeListed(t *testing.T) {
	f := newInstallFixture(t)
	f.plug.Err = errors.New("the plugin store did not answer")
	_, err := f.reg.Invoke(t.Context(), byThread("s-free"), "plugin.enable", map[string]string{"plugin": "pulse"}, command.Confirmed(true), command.Yes("thread"))
	a := f.queue.take()
	if a != nil || err == nil || f.changed() != 0 {
		t.Errorf("asked %+v, err %v, %d changes", a, err, f.changed())
	}
	_, err = f.reg.Invoke(t.Context(), command.Context{Origin: command.OriginCLI}, "plugin.enable", map[string]string{"plugin": "pulse"})
	var ce *command.ConfirmError
	if !errors.As(err, &ce) || f.changed() != 0 {
		t.Errorf("the user's terminal: err %v, %d changes", err, f.changed())
	}
}

// A watch is followed without Asks (WatchRequest), so a command that asks and can be watched is a
// read that refuses its readers itself: terminal.text's read lets a sandboxed thread have only
// what it may read by itself (pageop/terminals.go CheckReaders, TestTerminalTextReaders). Its
// watch names the thread as the reader, so that the read checks it.
func TestWatchedAsksAreReadsThatCheckTheirReaders(t *testing.T) {
	reg := newRegistry()
	if err := all.Register(reg, all.Deps{Emitter: &commandtest.Emitter{}, Terminal: &commandtest.Terminal{}}); err != nil {
		t.Fatal(err)
	}
	if got, want := reg.WatchedAsking(), []string{"terminal.text"}; !slices.Equal(got, want) {
		t.Fatalf("commands that ask and can be watched: %v, want %v: a new one needs a read that refuses the readers it would ask about", got, want)
	}
	q, err := reg.WatchRequest(t.Context(), byThread("s-1"), "terminal.text", map[string]string{"terminal": "t-shell"})
	if err != nil {
		t.Fatal(err)
	}
	if q.ThreadID != "s-1" || !q.By.Agent || q.By.Thread != "s-1" {
		t.Errorf("the watch reads as %q by %+v, want the thread s-1 as its reader", q.ThreadID, q.By)
	}
}
