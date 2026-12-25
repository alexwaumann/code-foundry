package project_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// app is a project with a bare origin, in a daemon that no file watcher and no poll tell of
// anything: main, a worktree on feat, and one on twin, which follows origin/feat as well.
type app struct {
	t                           *testing.T
	main, feat, twin, elsewhere string // elsewhere is another clone of the origin
	id                          string
	projects                    *project.Git
	ops                         *gitops.Manager
	pages                       *plugin.Manager
	bus                         *bus.Bus
	gone                        func() // runs once git has deleted a branch on origin
	removed                     func() // runs once git has removed a worktree
	pushesTo                    func() // runs once git has told where origin is
}

// Run is project.Runner, for a test that sets gone, removed or pushesTo.
func (a *app) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	out, err := project.ExecRunner{}.Run(ctx, dir, args...)
	if slices.Contains(args, "--delete") && a.gone != nil {
		a.gone()
	}
	if len(args) > 1 && args[0] == "worktree" && args[1] == "remove" && a.removed != nil {
		a.removed()
	}
	if len(args) > 1 && args[0] == "remote" && args[1] == "get-url" && a.pushesTo != nil {
		a.pushesTo()
	}
	return out, err
}

func (a *app) git(dir string, args ...string) {
	a.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		a.t.Fatalf("git %v in %s: %v\n%s", args, dir, err, out)
	}
}

func (a *app) commit(dir, file, content string) {
	a.t.Helper()
	if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0o644); err != nil {
		a.t.Fatal(err)
	}
	a.git(dir, "add", ".")
	a.git(dir, "commit", "-q", "-m", file)
}

// plain is git as the daemon runs it, which lets the store read some of it without a command.
func plain(*app) project.Runner { return nil }

func newApp(t *testing.T, runner func(*app) project.Runner) *app {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(root, "gitconfig")
	if err := os.WriteFile(cfg, []byte("[user]\n\tname = Test\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", cfg)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")

	a := &app{t: t, main: filepath.Join(root, "main"), feat: filepath.Join(root, "feat"), twin: filepath.Join(root, "twin"), elsewhere: filepath.Join(root, "elsewhere")}
	a.git(root, "init", "-q", "--bare", "origin.git")
	a.git(root, "clone", "-q", "origin.git", a.main)
	a.commit(a.main, "README", "hello\n")
	a.git(a.main, "push", "-q", "-u", "origin", "main")
	a.git(a.main, "remote", "set-head", "origin", "main")
	a.git(a.main, "worktree", "add", "-q", "-b", "feat", a.feat)
	a.git(a.feat, "push", "-q", "-u", "origin", "feat")
	a.git(a.main, "worktree", "add", "-q", "--track", "-b", "twin", a.twin, "origin/feat")
	a.git(root, "clone", "-q", "origin.git", a.elsewhere)

	d := pageoptest.Deps()
	a.bus = d.Bus
	a.projects, err = project.Start(t.Context(), project.Options{
		DB: dbtest.Open(t), Bus: d.Bus, WorktreeRoot: filepath.Join(root, "worktrees"), AllowedRoot: root, FetchInterval: -1, PollInterval: -1, Runner: runner(a),
	}.Unwatched())
	if err != nil {
		t.Fatal(err)
	}
	a.ops = gitops.New(gitops.Options{Journal: operation.NewJournal(d.Bus, nil), Projects: a.projects})
	d.Git = a.projects
	providers, err := pageop.Providers(d)
	if err != nil {
		t.Fatal(err)
	}
	a.pages, err = plugin.New(plugin.Options{Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: d.Bus, Providers: providers})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.pages.Close(); _ = a.ops.Close(); _ = a.projects.Close() })
	return a
}

// begin registers the project as it is now.
func (a *app) begin() {
	a.t.Helper()
	p, err := a.projects.Register(a.t.Context(), a.main)
	if err != nil {
		a.t.Fatal(err)
	}
	a.id = p.ID
	a.reread()
}

// reread has the store read everything again.
func (a *app) reread() {
	a.t.Helper()
	if err := a.projects.Refresh(a.t.Context(), a.id); err != nil {
		a.t.Fatal(err)
	}
}

func (a *app) read(resource string, args map[string]string) string {
	a.t.Helper()
	args["project"] = a.id
	b, err := json.Marshal(args)
	if err != nil {
		a.t.Fatal(err)
	}
	res := a.pages.ReadArtifactResource(a.t.Context(), resource, string(b))
	if res.Err != nil {
		a.t.Fatalf("%s %s: %v", resource, b, res.Err)
	}
	return string(res.Data)
}

// shown is what pages show of the project.
func (a *app) shown() map[string]string {
	a.t.Helper()
	out := map[string]string{"worktrees": a.read("worktree.list", map[string]string{}), "refs": a.read("git.branch.list", map[string]string{})}
	for name, dir := range map[string]string{"main": a.main, "feat": a.feat, "twin": a.twin} {
		out["worktree of "+name] = a.read("worktree.list", map[string]string{"worktree": dir})
		out["changes in "+name] = a.read("diff.get", map[string]string{"worktree": dir, "base": "HEAD"})
	}
	return out
}

// counts picks an upstream's or a base's counts out of a checkout's JSON.
func counts(checkout, of string) string {
	m := regexp.MustCompile(`"` + of + `":\{"name":"([^"]+)",(?:"gone":false,)?"ahead":(\d+),"behind":(\d+)`).FindStringSubmatch(checkout)
	if m == nil {
		return "none"
	}
	return m[1] + " +" + m[2] + " -" + m[3]
}

// When an operation is reported as finished, pages read the state it left: the same as after
// everything has been read again.
func TestOperationFinishesWithItsResultShown(t *testing.T) {
	for _, tt := range []struct {
		name    string
		prepare func(*app)
		run     func(context.Context, *app) (operation.Op, error)
		fails   string
		want    map[string]string // "<checkout> upstream" or "<checkout> base": its counts
		ref     string            // a ref that is listed now
	}{
		{
			name:    "push of a branch, which another checkout follows",
			prepare: func(a *app) { a.commit(a.feat, "one", "1\n"); a.commit(a.feat, "two", "2\n") },
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Push(ctx, gitops.PushOptions{WorktreePath: a.feat})
			},
			want: map[string]string{"feat upstream": "origin/feat +0 -0", "twin upstream": "origin/feat +0 -2"},
		},
		{
			name: "first push of a branch",
			prepare: func(a *app) {
				a.git(a.feat, "switch", "-q", "-c", "fresh")
				a.commit(a.feat, "one", "1\n")
			},
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Push(ctx, gitops.PushOptions{WorktreePath: a.feat})
			},
			want: map[string]string{"feat upstream": "origin/fresh +0 -0"},
			ref:  "origin/fresh",
		},
		{
			name: "push of what is on the remote already",
			prepare: func(a *app) {
				a.commit(a.feat, "one", "1\n")
				a.git(a.feat, "push", "-q", "../origin.git", "feat") // origin/feat does not move
			},
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Push(ctx, gitops.PushOptions{WorktreePath: a.feat})
			},
			want: map[string]string{"feat upstream": "origin/feat +0 -0"},
		},
		{
			name:    "push of the default branch",
			prepare: func(a *app) { a.commit(a.main, "one", "1\n") },
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Push(ctx, gitops.PushOptions{WorktreePath: a.main})
			},
			want: map[string]string{"main upstream": "origin/main +0 -0", "feat base": "origin/main +0 -1", "twin base": "origin/main +0 -1"},
		},
		{
			name: "fetch",
			prepare: func(a *app) {
				a.commit(a.elsewhere, "one", "1\n")
				a.git(a.elsewhere, "push", "-q", "origin", "main", "main:feat", "main:new")
			},
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Fetch(ctx, gitops.FetchOptions{WorktreePath: a.main})
			},
			want: map[string]string{"main upstream": "origin/main +0 -1", "feat upstream": "origin/feat +0 -1", "twin base": "origin/main +0 -1"},
			ref:  "origin/new",
		},
		{
			name: "pull",
			prepare: func(a *app) {
				a.commit(a.elsewhere, "README", "from elsewhere\n")
				a.git(a.elsewhere, "push", "-q", "origin", "main")
			},
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Pull(ctx, gitops.PullOptions{WorktreePath: a.main})
			},
			want: map[string]string{"main upstream": "origin/main +0 -0", "feat base": "origin/main +0 -1"},
		},
		{
			name: "pull that cannot fast-forward, but has fetched",
			prepare: func(a *app) {
				a.commit(a.elsewhere, "one", "1\n")
				a.git(a.elsewhere, "push", "-q", "origin", "main", "main:new")
				a.commit(a.main, "two", "2\n")
			},
			run: func(ctx context.Context, a *app) (operation.Op, error) {
				return a.ops.Pull(ctx, gitops.PullOptions{WorktreePath: a.main})
			},
			fails: "fast-forward",
			want:  map[string]string{"main upstream": "origin/main +1 -1", "feat base": "origin/main +0 -1"},
			ref:   "origin/new",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			a := newApp(t, plain)
			a.begin()
			tt.prepare(a)
			if err := a.projects.AfterOperation(t.Context(), project.Operated{ProjectID: a.id, Worktree: a.main}); err != nil {
				t.Fatal(err) // what prepare did is known before the operation
			}
			before := a.shown()
			q := bus.NewQueue(a.bus, 0, func() {})
			defer q.Close()
			q.Listen(reflect.TypeFor[project.CheckoutChanged]())
			q.Listen(reflect.TypeFor[project.GitStatusChanged]())

			op, err := tt.run(t.Context(), a)
			if err != nil || op.OK() != (tt.fails == "") || !strings.Contains(op.Summary, tt.fails) {
				t.Fatalf("op = %+v, err %v", op, err)
			}
			oneAction(t, q.Take())
			now := a.shown()
			for key, want := range tt.want {
				name, of, _ := strings.Cut(key, " ")
				if got := counts(now["worktree of "+name], of); got != want {
					t.Errorf("%s = %q, want %q (before: %q)", key, got, want, counts(before["worktree of "+name], of))
				}
			}
			if tt.ref != "" && (strings.Contains(before["refs"], `"`+tt.ref+`"`) || !strings.Contains(now["refs"], `"`+tt.ref+`"`)) {
				t.Errorf("%s: before %s, now %s", tt.ref, before["refs"], now["refs"])
			}
			a.reread()
			for what, then := range a.shown() {
				if now[what] != then {
					t.Errorf("%s when the operation finished:\n%s\nafter everything was read again:\n%s", what, now[what], then)
				}
			}
		})
	}
}

// oneAction checks that all of changes are parts of one action, so that a page with the refs
// and the counts that follow from them gets both together.
func oneAction(t *testing.T, changes []bus.Change) {
	t.Helper()
	var during *bus.Action
	actions := 0
	for _, c := range changes {
		switch {
		case c.Began != nil:
			during, actions = c.Began, actions+1
		case c.Ended != nil:
			during = nil
		}
		for _, e := range c.Events {
			if during == nil || !during.Has(e.Value) {
				t.Errorf("%T %+v is not a part of the operation", e.Value, e.Value)
			}
		}
	}
	if actions != 1 || during != nil {
		t.Errorf("%d actions, want one that has ended", actions)
	}
}

// watch follows a page operation. The result waits for its next value that says what pick
// looks for.
func (a *app) watch(resource string, args map[string]string) (until func(what string, found func(string) bool)) {
	a.t.Helper()
	args["project"] = a.id
	b, err := json.Marshal(args)
	if err != nil {
		a.t.Fatal(err)
	}
	ch, err := a.pages.WatchData(a.t.Context(), plugin.DataCall{Resource: resource, Args: string(b)})
	if err != nil {
		a.t.Fatal(err)
	}
	return func(what string, found func(string) bool) {
		a.t.Helper()
		last := ""
		for {
			select {
			case res := <-ch:
				if last = string(res.Data); res.Err == nil && found(last) {
					return
				}
			case <-time.After(10 * time.Second): // nothing else will come: there is no watcher
				a.t.Fatalf("%s %s: no value after %s", resource, what, last)
			}
		}
	}
}

func has(text string) func(string) bool {
	return func(data string) bool { return strings.Contains(data, text) }
}

func lacks(text string) func(string) bool {
	return func(data string) bool { return !strings.Contains(data, text) }
}

// A deleted branch leaves the lists of those who watch them, and the checkouts that follow
// it, by the time the deletion is confirmed.
func TestDeletedBranchIsShown(t *testing.T) {
	a := newApp(t, func(a *app) project.Runner { return a })
	a.git(a.main, "worktree", "remove", a.feat)
	a.begin()
	refs := a.watch("git.branch.list", map[string]string{})
	twin := a.watch("worktree.list", map[string]string{"worktree": a.twin})
	refs("before", has(`"feat"`))
	twin("before", has(`"name":"origin/feat","gone":false`))

	res, err := a.projects.DeleteBranch(t.Context(), project.DeleteBranchOptions{ProjectID: a.id, Branch: "feat", Remote: true})
	if err != nil || !res.Local || !res.Remote {
		t.Fatalf("deleted %+v, %v", res, err)
	}
	if got := a.read("git.branch.list", map[string]string{}); strings.Contains(got, "feat") {
		t.Errorf("refs once it is confirmed: %s", got)
	}
	if got := a.read("worktree.list", map[string]string{"worktree": a.twin}); !strings.Contains(got, `"name":"origin/feat","gone":true`) {
		t.Errorf("a checkout that follows it, once it is confirmed: %s", got)
	}
	refs("after", lacks("feat"))
	twin("after", has(`"gone":true`))

	// One that is refused has asked origin, and what it learned is shown as well.
	a.commit(a.elsewhere, "one", "1\n")
	a.git(a.elsewhere, "push", "-q", "origin", "main:theirs")
	if _, err := a.projects.DeleteBranch(t.Context(), project.DeleteBranchOptions{ProjectID: a.id, Branch: "theirs", Remote: true}); err == nil {
		t.Fatal("deleted a branch that is not merged")
	}
	refs("after a refusal", has(`"origin/theirs"`))

	// The caller may leave once GitHub was changed: the rest goes on, and what is left to read
	// is read all the same.
	a.git(a.elsewhere, "push", "-q", "origin", "main:feat")
	a.git(a.main, "fetch", "-q")
	a.reread()
	twin("with the branch back", has(`"gone":false`))
	ctx, leave := context.WithCancel(t.Context())
	a.gone = leave
	_, err = a.projects.DeleteBranch(ctx, project.DeleteBranchOptions{ProjectID: a.id, Branch: "feat", Remote: true, Force: true})
	if left := (*detached.Error)(nil); err != nil && !errors.As(err, &left) {
		t.Fatalf("its caller left as origin's branch went, and was told %v", err)
	}
	twin("after its caller left", has(`"gone":true`))

	// One whose caller left once every check had passed, before anything was deleted, deletes it
	// all the same, and shows what it deleted.
	a.git(a.elsewhere, "push", "-q", "origin", "main:feat")
	a.git(a.main, "fetch", "-q")
	a.reread()
	twin("with the branch back again", has(`"gone":false`))
	ctx, leave = context.WithCancel(t.Context())
	a.gone, a.pushesTo = nil, leave
	_, err = a.projects.DeleteBranch(ctx, project.DeleteBranchOptions{ProjectID: a.id, Branch: "feat", Remote: true, Force: true})
	if left := (*detached.Error)(nil); err != nil && !errors.As(err, &left) {
		t.Fatalf("its caller left before origin's branch went, and was told %v", err)
	}
	twin("after its caller left first", has(`"gone":true`))
}

// A caller who leaves while git removes a worktree stops nothing: git ends its work, the
// branch goes with it, and whoever watches the branches hears of it.
func TestWorktreeRemovalGoesOnWithoutItsCaller(t *testing.T) {
	a := newApp(t, func(a *app) project.Runner { return a })
	a.begin()
	refs := a.watch("git.branch.list", map[string]string{})
	refs("before", has(`"name":"feat"`))
	ctx, leave := context.WithCancel(t.Context())
	a.removed = leave

	err := a.projects.RemoveWorktree(ctx, project.RemoveWorktreeOptions{ProjectID: a.id, Path: a.feat, DeleteBranch: true, Force: true})
	if left := (*detached.Error)(nil); err != nil && !errors.As(err, &left) {
		t.Fatalf("its caller left as git removed the worktree, and was told %v", err)
	}
	refs("after its caller left", lacks(`"name":"feat"`))
	if _, err := os.Stat(a.feat); !os.IsNotExist(err) {
		t.Errorf("the worktree's folder: %v", err)
	}
}

// A branch that goes with its worktree is a ref that moved for every other checkout. Whoever
// watches one hears of it, also when the watcher has the store list the worktrees again after
// this one went and before its branch did.
func TestBranchOfARemovedWorktreeIsShown(t *testing.T) {
	a := newApp(t, func(a *app) project.Runner { return a })
	a.git(a.twin, "branch", "-q", "--set-upstream-to=feat")
	a.begin()
	main, twin := map[string]string{"worktree": a.main, "base": "HEAD"}, map[string]string{"worktree": a.twin}
	if got := a.read("worktree.list", twin); !strings.Contains(got, `"name":"feat","gone":false`) {
		t.Fatalf("a checkout that follows it: %s", got)
	}
	before := a.read("diff.get", main)
	changes := a.watch("diff.get", main)
	changes("before", func(data string) bool { return data == before })
	a.removed = a.reread

	if err := a.projects.RemoveWorktree(t.Context(), project.RemoveWorktreeOptions{ProjectID: a.id, Path: a.feat, DeleteBranch: true, Force: true}); err != nil {
		t.Fatal(err)
	}
	if got := a.read("worktree.list", twin); !strings.Contains(got, `"name":"feat","gone":true`) {
		t.Errorf("a checkout that follows it, once it is gone: %s", got)
	}
	after := a.read("diff.get", main)
	if after == before {
		t.Fatal("the branch went, and no comparison is said to have another result")
	}
	changes("after", func(data string) bool { return data == after })
}

// A file that the app writes is in what shows its checkout without a watcher's help.
func TestWrittenFileIsShown(t *testing.T) {
	a := newApp(t, plain)
	a.begin()
	changes := a.watch("diff.get", map[string]string{"worktree": a.feat, "base": "HEAD"})
	worktree := a.watch("worktree.list", map[string]string{"worktree": a.feat})
	changes("before", has(`"items":[]`))
	worktree("before", has(`"modified":0`))

	link := filepath.Join(filepath.Dir(a.feat), "link")
	if err := os.Symlink(a.feat, link); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(link, "README"), []byte("edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	a.projects.FileWritten(filepath.Join(link, "README"))
	changes("after", has(`"path":"README"`))
	worktree("after", has(`"modified":1`))
}
