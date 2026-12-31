package command_test

import (
	"fmt"
	"maps"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// What speaks for the user, with the threads that s-lead started: s-worker, which started s-sub.
// s-user is the user's.
type userFixture struct {
	reg     *command.Registry
	queue   *userQueue
	threads *commandtest.Thread
	project *commandtest.Project
}

func newUserFixture(t *testing.T) userFixture {
	t.Helper()
	f := userFixture{reg: newRegistry(), queue: &userQueue{}, project: &commandtest.Project{},
		threads: &commandtest.Thread{Current: &v1.Thread{}, Others: []*v1.Thread{
			{Id: "s-lead"}, {Id: "s-user"},
			{Id: "s-worker", CreatedBy: "s-lead"}, {Id: "s-sub", CreatedBy: "s-worker"},
		}}}
	start := time.Unix(1000, 0)
	if err := all.Register(f.reg, all.Deps{
		Daemon:  command.DaemonInfo{PID: 42, Version: version.Info{Version: "1.2.3"}, Started: start, Home: "/h", Now: func() time.Time { return start }},
		Emitter: &commandtest.Emitter{}, Terminal: &commandtest.Terminal{}, Project: f.project, Thread: f.threads,
	}); err != nil {
		t.Fatal(err)
	}
	f.reg.SetUserQueue(f.queue)
	return f
}

// removed is how many threads the backend was told to remove.
func (f userFixture) removed() int {
	n := 0
	for _, c := range f.threads.Requests() {
		if _, ok := c.(commandtest.RemoveThread); ok {
			n++
		}
	}
	return n
}

// unregistered is how many projects the backend was told to stop tracking.
func (f userFixture) unregistered() int {
	n := 0
	for _, c := range f.project.Requests() {
		if _, ok := c.(commandtest.UnregisterProject); ok {
			n++
		}
	}
	return n
}

// Whose call of what speaks for the user waits for them: a thread's in every thread, a page's in
// the app's dialog, and what the user does themselves as it always did. Neither a thread's --yes
// nor a page's yes answers for the user, and one yes answers once.
func TestWhoAsksForTheUser(t *testing.T) {
	yes, confirmed := command.Yes("cli"), command.Confirmed(true)
	page := command.Context{ActiveThreadID: "s-1", Window: true, Origin: command.OriginPage}
	tests := []struct {
		name string
		ctx  command.Context
		opts []command.InvokeOption
		want string // "queued", "runs", "question" (the command's own) or "refused"
	}{
		{"a sandboxed thread", byThread("s-1"), nil, "queued"},
		{"a thread without a sandbox", byThread("s-free"), nil, "queued"},
		{"with its --yes", byThread("s-free"), []command.InvokeOption{yes, confirmed}, "queued"},
		{"an agent of no thread", command.Context{}.ByAgent(""), []command.InvokeOption{yes}, "refused"},
		{"the user's window", command.Context{Window: true, ActiveView: "projects", ActiveProjectID: "r1"}, nil, "question"},
		{"the user's window, answered", command.Context{Window: true, ActiveView: "projects", ActiveProjectID: "r1"}, []command.InvokeOption{confirmed}, "runs"},
		{"the user's terminal", command.Context{Origin: command.OriginCLI}, nil, "question"},
		{"the user's terminal with --yes", command.Context{Origin: command.OriginCLI}, []command.InvokeOption{yes}, "runs"},
		{"an installed plugin with its yes", command.Context{Window: true, Origin: command.OriginPlugin}, []command.InvokeOption{command.Yes("plugin")}, "runs"},
		{"a page", page, nil, "question"},
		{"a page with its yes", page, []command.InvokeOption{command.Yes("page")}, "question"},
		{"a page of a thread without a sandbox", command.Context{ActiveThreadID: "s-free", Window: true, Origin: command.OriginPage}, nil, "question"},
		{"a page, once the user agreed", page, []command.InvokeOption{confirmed}, "runs"},
		{"what the user allowed", byThread("s-1"), []command.InvokeOption{command.Allowed()}, "runs"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newUserFixture(t)
			_, err := f.reg.Invoke(t.Context(), tt.ctx, "project.remove", map[string]string{"project": "r1"}, tt.opts...)
			got := "runs"
			switch ce := asked(err); {
			case ce != nil:
				got = "question"
				if ce.Title != "Remove Project" || !strings.HasPrefix(ce.Message, "Remove project r1 from Code Foundry?") || ce.Label != "Remove" {
					t.Errorf("asked %+v, want the user's own question", ce)
				}
			case connect.CodeOf(err) == connect.CodePermissionDenied:
				got = "refused"
			case err != nil:
				t.Fatal(err)
			case f.queue.take() != nil:
				got = "queued"
			}
			if got != tt.want {
				t.Errorf("%s, want %s (%v)", got, tt.want, err)
			}
			if n := f.unregistered(); (n > 0) != (tt.want == "runs") {
				t.Errorf("%d projects removed", n)
			}
		})
	}
}

// The card asks what the user's own question asks, and a yes carries out the whole call once.
func TestWhatIsAskedForTheUser(t *testing.T) {
	tests := []struct {
		name, command string
		args          map[string]string
		title, note   string
		allow         string
		call          map[string]string
	}{
		{"removing a project", "project.remove", map[string]string{"project": "r1"},
			"Remove project r1 from Code Foundry?", "Its threads lose their worktree.", "Remove", map[string]string{"project": "r1"}},
		{"removing the user's thread", "thread.remove", map[string]string{"thread": "s-user"},
			"Remove thread s-user?", "the thread is deleted with its conversation", "Remove", map[string]string{"thread": "s-user"}},
		{"removing threads of which one is not its own", "thread.remove", map[string]string{"thread": "s-worker,s-user"},
			"Remove 2 threads?", "", "Remove", map[string]string{"thread": "s-worker,s-user"}},
		{"stopping the daemon", "daemon.stop", nil, "Stop the daemon?", "It stays off until", "Stop", map[string]string{"asked-unsaved": "[]"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newUserFixture(t)
			args := maps.Clone(tt.args)
			if args == nil {
				args = map[string]string{}
			}
			args["reason"] = "the work is done"
			res, err := f.reg.Invoke(t.Context(), byThread("s-lead"), tt.command, args)
			if err != nil {
				t.Fatal(err)
			}
			a := f.queue.take()
			if a == nil {
				t.Fatalf("nothing asked: %q", res.Message)
			}
			// The card's title is the question, and its note the text under it (ConfirmDetail).
			if a.Action != tt.command || !strings.HasPrefix(a.Title, tt.title) || !strings.Contains(a.Title+"\n"+a.Note, tt.note) || a.Allow != tt.allow ||
				!a.Danger || a.InThread || a.Reason != "The work is done." || a.Summary != strings.TrimSuffix(a.Title, "?") {
				t.Errorf("asked %+v", a)
			}
			if a.Call == nil || a.Call.Command != tt.command || !maps.Equal(a.Call.Args, tt.call) {
				t.Errorf("calls %+v, want %v", a.Call, tt.call)
			}
			if f.removed()+f.unregistered() > 0 {
				t.Errorf("it ran before the user's yes")
			}
			if a.Call.Command == "daemon.stop" {
				return // this daemon cannot stop itself
			}
			if _, err := f.reg.CarryOut(t.Context(), "s-lead", *a.Call); err != nil || f.removed()+f.unregistered() == 0 || f.queue.take() != nil {
				t.Errorf("the yes: %v", err)
			}
		})
	}
}

// What a thread does to what it started, and a call that does not do what speaks for the user,
// ask nothing more than the user's own call does.
func TestWhatAsksNothingOfTheUser(t *testing.T) {
	for _, tt := range []struct {
		name, by, command string
		args              map[string]string
	}{
		{"removing a thread it started", "s-lead", "thread.remove", map[string]string{"thread": "s-worker"}},
		{"and one that that thread started", "s-lead", "thread.remove", map[string]string{"thread": "s-sub,s-worker"}},
		{"a worker that removes its own", "s-worker", "thread.remove", map[string]string{"thread": "s-sub"}},
		{"relaunching the window alone", "s-lead", "app.restart", map[string]string{"window": "true"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newUserFixture(t)
			_, err := f.reg.Invoke(t.Context(), byThread(tt.by), tt.command, tt.args, command.Yes("cli"))
			if a := f.queue.take(); a != nil || asked(err) != nil {
				t.Errorf("asked %+v, %v", a, err)
			}
		})
	}
	t.Run("a thread above is not its own", func(t *testing.T) {
		f := newUserFixture(t)
		if _, err := f.reg.Invoke(t.Context(), byThread("s-sub"), "thread.remove", map[string]string{"thread": "s-lead"}); err != nil || f.queue.take() == nil {
			t.Errorf("nothing asked: %v", err)
		}
	})
}

// A card names all that its yes carries out: every thread that thread.remove deletes, where the
// user's own question names ten and counts the rest, and the other changes that wait with
// workspace.edit's removal of a project.
func TestUserCardNamesAll(t *testing.T) {
	f := newUserFixture(t)
	var ids []string
	for i := range 12 {
		id := fmt.Sprintf("s-x%02d", i)
		ids = append(ids, id)
		f.threads.Others = append(f.threads.Others, &v1.Thread{Id: id, Name: "job " + strconv.Itoa(i)})
	}
	if _, err := f.reg.Invoke(t.Context(), byThread("s-lead"), "thread.remove", map[string]string{"thread": strings.Join(ids, ","), "reason": "done"}); err != nil {
		t.Fatal(err)
	}
	a := f.queue.take()
	if a == nil {
		t.Fatal("nothing asked")
	}
	if card := a.Title + "\n" + a.Note; !strings.HasPrefix(a.Title, "Remove 12 threads?") || !strings.Contains(card, "job 0, job 1") || !strings.Contains(card, "job 10, job 11.") || strings.Contains(card, "more") {
		t.Errorf("the card: %+v", a)
	}
	_, err := f.reg.Invoke(t.Context(), command.Context{}, "thread.remove", map[string]string{"thread": strings.Join(ids, ",")})
	if ce := asked(err); ce == nil || !strings.Contains(ce.Message, "and 2 more") {
		t.Errorf("the user's own question: %v", err)
	}

	reg, q := newRegistry(), &userQueue{}
	ws := listWorkspaces{ws: []*v1.Workspace{{Id: "w-000000000001", Name: "shop"}}}
	if err := command.RegisterWorkspace(reg, ws, nil); err != nil {
		t.Fatal(err)
	}
	reg.SetUserQueue(q)
	args := map[string]string{"workspace": "shop", "remove-project": "r1", "add-project": "r3", "primary": "r2", "root": "/Users/me/shop", "reason": "tidy"}
	if _, err := reg.Invoke(t.Context(), byThread("s-lead"), "workspace.edit", args); err != nil {
		t.Fatal(err)
	}
	want := "The same call also adds the project r3, sets where new threads start to r2 and points its root at "
	if a := q.take(); a == nil || !strings.Contains(a.Title+"\n"+a.Note, want) {
		t.Errorf("the card of workspace.edit: %+v, want %q", a, want)
	}
	// A name that the card looks up has each character that the user would not see written out.
	ws.ws[0].Name = "sh\u202eop"
	args["workspace"] = "w-000000000001"
	if _, err := reg.Invoke(t.Context(), byThread("s-lead"), "workspace.edit", args); err != nil {
		t.Fatal(err)
	}
	if a := q.take(); a == nil || !strings.Contains(a.Title+" "+a.Note, "from workspace sh<U+202E>op?") {
		t.Errorf("the card of workspace.edit with a hidden character in its name: %+v", a)
	}
}
