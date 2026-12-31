package command_test

import (
	"errors"
	"maps"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// modeFixture has a thread in each mode: s-sup supervised, s-edits accept-edits, s-auto auto,
// and s-free, out of a sandbox, supervised.
type modeFixture struct {
	reg   *command.Registry
	fake  *threadtest.Fake
	queue *userQueue
}

func newModeFixture(t *testing.T) modeFixture {
	t.Helper()
	b := bus.New()
	f := modeFixture{reg: command.NewRegistry(), fake: threadtest.New(b), queue: &userQueue{}}
	threads := api.NewThread(f.fake, b)
	if err := errors.Join(command.RegisterThread(f.reg, threads), command.RegisterThreadLifecycle(f.reg, threads, &commandtest.Emitter{})); err != nil {
		t.Fatal(err)
	}
	f.reg.SetUserQueue(f.queue)
	for _, s := range []thread.Thread{
		{ID: "s-sup", Name: "plan", PermissionMode: thread.PermissionSupervised},
		{ID: "s-edits", Name: "fix", PermissionMode: thread.PermissionAcceptEdits},
		{ID: "s-auto", Name: "try", PermissionMode: thread.PermissionAuto},
		{ID: "s-free", Name: "free", PermissionMode: thread.PermissionSupervised},
	} {
		s.State, s.ProjectID, s.WorktreePath = thread.StateConnected, "r1", "/w"
		f.fake.Put(s)
	}
	return f
}

// changed is how many threads the call started or changed the mode of.
func (f modeFixture) changed() int {
	n := 0
	for _, c := range f.fake.Calls() {
		if strings.HasPrefix(c, "Create ") || strings.HasPrefix(c, "SetPermissionMode ") {
			n++
		}
	}
	return n
}

// A sandboxed thread that starts a thread, or changes one, with more freedom than its own mode
// asks the user, the default mode included. As free or stricter asks nothing, and neither does
// a thread out of a sandbox. The whole call waits.
func TestLooserModeAsks(t *testing.T) {
	tests := []struct {
		name, by, command string
		args              map[string]string
		title, note       string            // "" when nothing is asked
		call              map[string]string // what the yes carries out
	}{
		{name: "a supervised thread starts an auto one", by: "s-sup", command: "thread.new", args: map[string]string{"prompt": "fix it", "permission": "auto", "worktree": "/w"},
			title: "Start a thread in Auto?", note: "This thread is in Supervised, which asks before edits and commands. In Auto, Claude decides what runs and what asks.",
			call: map[string]string{"prompt": "fix it", "permission": "auto", "worktree": "/w"}},
		{name: "by the default mode", by: "s-edits", command: "thread.new", args: map[string]string{"prompt": "fix it", "worktree": "/w"},
			title: "Start a thread in Auto?", note: "This thread is in Accept Edits, which asks before commands.",
			call: map[string]string{"prompt": "fix it", "permission": "auto", "worktree": "/w"}},
		{name: "a supervised thread starts one that accepts edits", by: "s-sup", command: "thread.new", args: map[string]string{"prompt": "p", "permission": "accept-edits", "worktree": "/w"},
			title: "Start a thread in Accept Edits?", note: "In Accept Edits, edits run without asking.",
			call: map[string]string{"prompt": "p", "permission": "accept-edits", "worktree": "/w"}},
		{name: "a thread loosens its own mode", by: "s-sup", command: "thread.edit", args: map[string]string{"thread": "s-sup", "permission": "auto", "effort": "high"},
			title: "Put this thread in Auto?", note: "The same call also sets its reasoning to High.",
			call: map[string]string{"thread": "s-sup", "permission": "auto", "effort": "high"}},
		{name: "or another's", by: "s-edits", command: "thread.edit", args: map[string]string{"thread": "s-sup", "permission": "auto"},
			title: "Put the thread plan in Auto?", call: map[string]string{"thread": "s-sup", "permission": "auto"}},

		{name: "the same mode", by: "s-sup", command: "thread.new", args: map[string]string{"prompt": "p", "permission": "supervised", "worktree": "/w"}},
		{name: "a stricter one", by: "s-auto", command: "thread.new", args: map[string]string{"prompt": "p", "permission": "supervised", "worktree": "/w"}},
		{name: "an auto thread with the default", by: "s-auto", command: "thread.new", args: map[string]string{"prompt": "p", "worktree": "/w"}},
		{name: "an auto thread loosens another", by: "s-auto", command: "thread.edit", args: map[string]string{"thread": "s-sup", "permission": "auto"}},
		{name: "a thread tightens its own", by: "s-edits", command: "thread.edit", args: map[string]string{"thread": "s-edits", "permission": "supervised"}},
		{name: "the mode it has", by: "s-sup", command: "thread.edit", args: map[string]string{"thread": "s-auto", "permission": "auto", "effort": "high"}},
		{name: "no mode in the call", by: "s-sup", command: "thread.edit", args: map[string]string{"thread": "s-sup", "effort": "high"}},
		{name: "a thread out of a sandbox", by: "s-free", command: "thread.new", args: map[string]string{"prompt": "p", "permission": "auto", "worktree": "/w"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newModeFixture(t)
			args := maps.Clone(tt.args)
			args["reason"] = "a worker for the tests"
			_, err := f.reg.Invoke(t.Context(), byThread(tt.by), tt.command, args, command.Yes("cli"))
			a := f.queue.take()
			if tt.title == "" {
				if a != nil || err != nil {
					t.Errorf("asked %+v, %v", a, err)
				}
				return
			}
			if err != nil || a == nil {
				t.Fatalf("nothing asked: %v", err)
			}
			if f.changed() > 0 {
				t.Errorf("it ran before the user's yes: %q", f.fake.Calls())
			}
			if a.Action != tt.command || a.Title != tt.title || !strings.Contains(a.Note, tt.note) || a.InThread || a.Reason != "A worker for the tests." {
				t.Errorf("asked %+v", a)
			}
			if a.Call == nil || a.Call.Command != tt.command || !maps.Equal(a.Call.Args, tt.call) {
				t.Fatalf("calls %+v, want %v", a.Call, tt.call)
			}
			if _, err := f.reg.CarryOut(t.Context(), tt.by, *a.Call); err != nil || f.changed() == 0 || f.queue.take() != nil {
				t.Errorf("the yes: %v, calls %q", err, f.fake.Calls())
			}
		})
	}
}

// A page asks in the app's dialog with its thread's mode. A page of no thread has none to be
// looser than.
func TestLooserModeOfAPage(t *testing.T) {
	for _, tt := range []struct {
		name, thread, mode, says string // says: "" when nothing is asked
	}{
		{"of an auto thread", "s-auto", "auto", ""},
		{"of a supervised thread", "s-sup", "auto", "The thread of this page is in Supervised"},
		{"of no thread", "", "auto", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newModeFixture(t)
			ctx := command.Context{ActiveThreadID: tt.thread, Window: true, Origin: command.OriginPage}
			_, err := f.reg.Invoke(t.Context(), ctx, "thread.new", map[string]string{"prompt": "p", "permission": tt.mode, "worktree": "/w"}, command.Yes("page"))
			ce := asked(err)
			switch {
			case tt.says == "" && err != nil:
				t.Fatalf("err = %v", err)
			case tt.says != "" && (ce == nil || !strings.Contains(ce.Message, tt.says)):
				t.Fatalf("asked %v, want %q", err, tt.says)
			}
			if (f.changed() > 0) != (tt.says == "") {
				t.Errorf("calls %q", f.fake.Calls())
			}
		})
	}
}

// All that a yes to thread.new starts can be read on its card: the first message as it is, in
// the box; where it runs, the model and reasoning that the call names, the files it attaches and
// the rest that it gives, in the note. A message with a character the user would not see is
// refused before it is asked. thread.edit names the values of what else the call changes.
func TestLooserModeCardShowsAll(t *testing.T) {
	for _, tt := range []struct {
		name string
		args map[string]string
		text string   // the box
		note []string // in the note
	}{
		{"where this thread runs", map[string]string{"prompt": "Fix the build.\n\nThen run the tests."},
			"Fix the build.\n\nThen run the tests.", []string{"It runs where this thread runs, in /w."}},
		{"a worktree, model and files", map[string]string{"prompt": "go", "worktree": "/w2", "model": "claude-sonnet-5-5[1m]", "effort": "high",
			"attachments": "/tmp/a.png\n/tmp/b.pdf", "name": "builder", "labels": "ci,fix", "budget": "5", "notify": "true"},
			"go", []string{"It runs in /w2.", "It runs with the model Sonnet 5.5 and reasoning High.", "Attached: /tmp/a.png, /tmp/b.pdf.",
				"Its name: builder.", "Labels: ci, fix.", "Budget: $5.", "It wakes the thread that starts it when it settles."}},
		{"a new worktree of a project", map[string]string{"prompt": "go", "project": "r1", "new-worktree": "true", "branch": "fix/x", "base": "main"},
			"go", []string{"It runs in r1, in a new worktree on the branch fix/x from main."}},
		{"projects, each from its base", map[string]string{"prompt": "go", "projects": "r1:main\nr1:dev", "new-worktree": "true"},
			"go", []string{"It runs in r1 (from main) and r1 (from dev), in a new worktree on a new branch."}},
		{"no project", map[string]string{"prompt": "go", "no-project": "true"}, "go", []string{"It runs in your home folder, with no project."}},
		{"a folder of a workspace", map[string]string{"prompt": "go", "workspace": "shop", "worktree": "/w/shop"},
			"go", []string{"It runs in /w/shop, in the workspace shop, with its projects and instructions."}},
		{"a project of a workspace", map[string]string{"prompt": "go", "workspace": "shop", "project": "r1", "worktree": ""},
			"go", []string{"It runs in r1, in the workspace shop, with its projects and instructions."}},
		{"a project, like another thread", map[string]string{"prompt": "go", "like": "s-auto", "project": "r2"},
			"go", []string{"It runs in r2, like the thread try (in /w, with its projects)."}},
		{"projects in a folder", map[string]string{"prompt": "go", "worktree": "/w2", "projects": "r1\nr2"},
			"go", []string{"It runs in /w2, with the projects r1 and r2."}},
		{"from origin's base", map[string]string{"prompt": "go", "new-worktree": "true", "base": "dev", "base-from-origin": "yes"},
			"go", []string{"in a new worktree on a new branch from origin's copy of dev, fetched first."}},
		{"from the local default branch", map[string]string{"prompt": "go", "new-worktree": "true", "base-from-origin": "no"},
			"go", []string{"in a new worktree on a new branch from the default branch as it is here, not fetched."}},
		{"another thread's", map[string]string{"prompt": "go", "created-by": "s-auto", "notify": "true"},
			"go", []string{"It is noted as created by the thread try, and goes under it.", "It wakes the thread try when it settles."}},
		{"like another thread", map[string]string{"prompt": "go", "like": "s-auto", "new-branch": "true"},
			"go", []string{"It runs where the thread try runs, in /w with its projects, in a new worktree on a new branch."}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newModeFixture(t)
			args := maps.Clone(tt.args)
			args["permission"], args["reason"] = "auto", "a worker"
			if _, err := f.reg.Invoke(t.Context(), byThread("s-sup"), "thread.new", args); err != nil {
				t.Fatal(err)
			}
			a := f.queue.take()
			if a == nil {
				t.Fatal("nothing asked")
			}
			if a.Text != tt.text || a.Command != "" {
				t.Errorf("the box: %q, command %q", a.Text, a.Command)
			}
			for _, n := range tt.note {
				if !strings.Contains(a.Note, n) {
					t.Errorf("the note does not say %q:\n%s", n, a.Note)
				}
			}
		})
	}
	for _, arg := range []string{"prompt", "worktree", "workspace", "project"} {
		t.Run("a hidden character in "+arg, func(t *testing.T) {
			f := newModeFixture(t)
			args := map[string]string{"prompt": "go", "permission": "auto", "worktree": "/w"}
			args[arg] += "\u202e"
			_, err := f.reg.Invoke(t.Context(), byThread("s-sup"), "thread.new", args)
			var ae *command.ArgError
			if !errors.As(err, &ae) || ae.Arg != arg || f.queue.take() != nil {
				t.Errorf("err = %v", err)
			}
		})
	}
	t.Run("a looked-up name with a hidden character", func(t *testing.T) {
		f := newModeFixture(t)
		s, _ := f.fake.Get(t.Context(), "s-auto")
		s.Name = "try\u202eyrt"
		f.fake.Put(s)
		if _, err := f.reg.Invoke(t.Context(), byThread("s-sup"), "thread.new", map[string]string{"prompt": "go", "permission": "auto", "like": "s-auto"}); err != nil {
			t.Fatal(err)
		}
		if a := f.queue.take(); a == nil || !strings.Contains(a.Note, "the thread try<U+202E>yrt runs") {
			t.Errorf("asked %+v", a)
		}
	})
	t.Run("thread.edit's values", func(t *testing.T) {
		f := newModeFixture(t)
		args := map[string]string{"thread": "s-sup", "permission": "auto", "model": "claude-sonnet-5-5[1m]", "budget": "0", "add-label": "ci", "remove-label": "wip", "workspace": "none"}
		if _, err := f.reg.Invoke(t.Context(), byThread("s-sup"), "thread.edit", args); err != nil {
			t.Fatal(err)
		}
		want := "The same call also sets its model to Sonnet 5.5, removes its budget, removes the labels wip, adds the labels ci and takes it out of its workspace."
		if a := f.queue.take(); a == nil || !strings.HasSuffix(a.Note, want) {
			t.Errorf("asked %+v, want the note to end %q", a, want)
		}
	})
}
