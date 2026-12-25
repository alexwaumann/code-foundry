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
			title: "Put this thread in Auto?", note: "The same call also changes its effort.",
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
			if a.Action != tt.command || a.Title != tt.title || !strings.Contains(a.Note, tt.note) || a.InThread || a.Reason != "a worker for the tests" {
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
