package gitops

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// isolateGit keeps a developer's global git config (signing, hooks) out of the tests.
func isolateGit(t *testing.T) {
	t.Helper()
	cfg := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(cfg, []byte("[user]\n\tname = Test\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", cfg)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v in %s: %v\n%s", args, dir, err, out)
	}
	return strings.TrimSpace(string(out))
}

func commit(t *testing.T, dir, file, content, msg string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", file)
	git(t, dir, "commit", "-q", "-m", msg)
}

// world is a bare origin with two clones, a and b, both on main and in sync.
type world struct {
	origin, a, b string
	projects     *projecttest.Fake
	bus          *bus.Bus
	journal      *operation.Journal
	m            *Manager
}

func resolved(t *testing.T, p string) string {
	t.Helper()
	r, err := filepath.EvalSymlinks(p)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func newWorld(t *testing.T, opts Options) *world {
	t.Helper()
	isolateGit(t)
	root := resolved(t, t.TempDir())
	w := &world{origin: filepath.Join(root, "origin.git"), a: filepath.Join(root, "a"), b: filepath.Join(root, "b"), bus: bus.New()}
	git(t, root, "init", "-q", "--bare", w.origin)
	git(t, root, "clone", "-q", w.origin, w.a)
	commit(t, w.a, "README", "hello\n", "initial")
	git(t, w.a, "push", "-q", "-u", "origin", "main")
	git(t, root, "clone", "-q", w.origin, w.b)

	w.projects = projecttest.New(w.bus)
	w.projects.Put(project.Project{ID: "ra", Path: w.a, Name: "a", GitHubSlug: "me/a", Remotes: []string{"origin"}, Worktrees: []project.Worktree{{ProjectID: "ra", Path: w.a, Branch: "main", IsMain: true}}})
	w.journal = operation.NewJournal(w.bus, nil)
	opts.Journal, opts.Projects = w.journal, w.projects
	w.m = New(opts)
	t.Cleanup(func() {
		_ = w.m.Close()
		if t.Failed() { // say what git said, also in an operation that Close had to end
			for _, op := range w.journal.Snapshot().Ops {
				t.Logf("%s in %s: %s\n%s", op.Title, op.WorktreePath, op.Summary, op.Output)
			}
		}
	})
	return w
}

// mustOp(t)(store.Method(...)) fails the test on an error and returns the op.
func mustOp(t *testing.T) func(operation.Op, error) operation.Op {
	return func(op operation.Op, err error) operation.Op {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return op
	}
}

func wantOK(t *testing.T, op operation.Op, summary string) {
	t.Helper()
	if !op.OK() {
		t.Fatalf("%s failed: %s\n%s", op.Title, op.Summary, op.Output)
	}
	if summary != "" && op.Summary != summary {
		t.Errorf("%s summary = %q, want %q\n%s", op.Title, op.Summary, summary, op.Output)
	}
}

func wantFailed(t *testing.T, op operation.Op, contains string) {
	t.Helper()
	if op.OK() {
		t.Fatalf("%s succeeded (%s), want failure\n%s", op.Title, op.Summary, op.Output)
	}
	if !strings.Contains(op.Summary, contains) {
		t.Errorf("%s summary = %q, want it to contain %q\n%s", op.Title, op.Summary, contains, op.Output)
	}
}

func TestPushFetchPullRoundTrip(t *testing.T) {
	w := newWorld(t, Options{})
	ctx := context.Background()

	// New branch without upstream: push sets origin/<branch> as upstream.
	git(t, w.a, "switch", "-q", "-c", "feat")
	commit(t, w.a, "f.txt", "1\n", "feat: one")
	op := mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a}))
	wantOK(t, op, "pushed feat to origin (new branch)")
	if got := git(t, w.a, "rev-parse", "--abbrev-ref", "feat@{upstream}"); got != "origin/feat" {
		t.Errorf("upstream = %q, want origin/feat", got)
	}
	if !strings.Contains(op.Output, "$ git push origin feat\n") || !strings.Contains(op.Output, "$ git config --replace-all branch.feat.merge refs/heads/feat\n") {
		t.Errorf("output lacks the push and what sets the upstream:\n%s", op.Output)
	}
	if op.ProjectID != "ra" || op.Branch != "feat" || op.Title != "Push feat" || op.WorktreePath != w.a || op.Duration <= 0 {
		t.Errorf("op = %+v", op)
	}

	// Pushing again: nothing to do.
	wantOK(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "already up to date")

	// b fetches the new branch, then fast-forwards main after a pushes to it.
	wantOK(t, mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b})), "fetched 1 updated ref")
	wantOK(t, mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b})), "already up to date")
	git(t, w.a, "switch", "-q", "main")
	commit(t, w.a, "m.txt", "m\n", "main: two")
	wantOK(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "pushed main to origin")
	op = mustOp(t)(w.m.Pull(ctx, PullOptions{WorktreePath: w.b}))
	wantOK(t, op, "fast-forwarded: 1 file changed, 1 insertion(+)")
	if git(t, w.b, "rev-parse", "HEAD") != git(t, w.a, "rev-parse", "HEAD") {
		t.Error("b is not at a's HEAD after pull")
	}
	op = mustOp(t)(w.m.Pull(ctx, PullOptions{WorktreePath: w.b, Title: "Auto pull origin/main"}))
	wantOK(t, op, "already up to date")
	if op.Title != "Auto pull origin/main" {
		t.Errorf("title = %q, want the one given", op.Title)
	}

	// Prune: the branch deleted on origin disappears from b's remote-tracking refs.
	git(t, w.a, "push", "-q", "origin", "--delete", "feat")
	wantOK(t, mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b})), "pruned 1 ref")
}

// A remote and branch fetch only that branch, into its remote-tracking ref, even in a
// clone whose refspec leaves it out; a missing branch fails the op.
func TestFetchRemoteBranch(t *testing.T) {
	w := newWorld(t, Options{})
	ctx := context.Background()
	git(t, w.a, "switch", "-q", "-c", "feat/x")
	commit(t, w.a, "f.txt", "1\n", "feat: one")
	git(t, w.a, "push", "-q", "origin", "feat/x")
	git(t, w.b, "remote", "set-branches", "origin", "main") // a single-branch clone

	wantOK(t, mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b})), "already up to date")
	git(t, w.b, "rev-parse", "--verify", "-q", "refs/remotes/origin/main")
	if out, err := exec.Command("git", "-C", w.b, "rev-parse", "--verify", "-q", "refs/remotes/origin/feat/x").Output(); err == nil {
		t.Fatalf("plain fetch created origin/feat/x (%s)", out)
	}
	op := mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b, Remote: "origin", Branch: "feat/x"}))
	wantOK(t, op, "")
	if op.Title != "Fetch origin/feat/x" || !strings.Contains(op.Output, "$ git fetch --prune -- origin +refs/heads/feat/x:refs/remotes/origin/feat/x") {
		t.Errorf("title %q, output:\n%s", op.Title, op.Output)
	}
	if git(t, w.b, "rev-parse", "origin/feat/x") != git(t, w.a, "rev-parse", "feat/x") {
		t.Error("origin/feat/x is not at a's feat/x")
	}
	git(t, w.b, "rev-parse", "--verify", "-q", "refs/remotes/origin/main") // not pruned
	wantFailed(t, mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b, Remote: "origin", Branch: "gone"})), "")
}

func TestFetchArgs(t *testing.T) {
	tests := []struct {
		name string
		o    FetchOptions
		want []string // nil: ErrInvalidArgument
	}{
		{name: "default", o: FetchOptions{}, want: []string{"fetch", "--prune"}},
		{name: "remote", o: FetchOptions{Remote: "upstream"}, want: []string{"fetch", "--prune", "--", "upstream"}},
		{name: "remote and branch", o: FetchOptions{Remote: "origin", Branch: "feat/a+b"},
			want: []string{"fetch", "--prune", "--", "origin", "+refs/heads/feat/a+b:refs/remotes/origin/feat/a+b"}},
		{name: "branch without remote", o: FetchOptions{Branch: "x"}},
		{name: "remote like an option", o: FetchOptions{Remote: "--upload-pack=x"}},
		{name: "remote with a slash", o: FetchOptions{Remote: "a/b"}},
		{name: "branch like an option", o: FetchOptions{Remote: "origin", Branch: "-x"}},
		{name: "branch with a colon", o: FetchOptions{Remote: "origin", Branch: "a:refs/heads/main"}},
		{name: "branch with a glob", o: FetchOptions{Remote: "origin", Branch: "a*"}},
		{name: "branch with a space", o: FetchOptions{Remote: "origin", Branch: "a b"}},
		{name: "branch with ..", o: FetchOptions{Remote: "origin", Branch: "a..b"}},
		{name: "branch ending in .lock", o: FetchOptions{Remote: "origin", Branch: "a/b.lock"}},
		{name: "branch with a hidden component", o: FetchOptions{Remote: "origin", Branch: "a/.b"}},
		{name: "branch with @{", o: FetchOptions{Remote: "origin", Branch: "a@{1}"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := fetchArgs(tt.o)
			if tt.want == nil {
				if !errors.Is(err, operation.ErrInvalidArgument) {
					t.Fatalf("args %q, err %v, want ErrInvalidArgument", got, err)
				}
				return
			}
			if err != nil || !slices.Equal(got, tt.want) {
				t.Errorf("args %q, err %v, want %q", got, err, tt.want)
			}
		})
	}
}

func TestDivergedBranches(t *testing.T) {
	w := newWorld(t, Options{})
	ctx := context.Background()
	commit(t, w.a, "README", "from a\n", "a: edit")
	git(t, w.a, "push", "-q")
	commit(t, w.b, "README", "from b\n", "b: conflicting edit")

	// ff-only refuses; the push is rejected.
	wantFailed(t, mustOp(t)(w.m.Pull(ctx, PullOptions{WorktreePath: w.b})), "fast-forward")
	wantFailed(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.b})), "[rejected]")

	// A conflicting rebase is aborted, leaving b where it was.
	head := git(t, w.b, "rev-parse", "HEAD")
	op := mustOp(t)(w.m.Pull(ctx, PullOptions{WorktreePath: w.b, Rebase: true}))
	wantFailed(t, op, "aborted")
	if got := git(t, w.b, "rev-parse", "HEAD"); got != head {
		t.Errorf("HEAD moved to %s after an aborted rebase", got)
	}
	if st := git(t, w.b, "status", "--porcelain"); st != "" {
		t.Errorf("worktree dirty after abort: %q", st)
	}

	// force-with-lease overwrites origin (b has seen origin's tip since the fetch).
	op = mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.b, ForceWithLease: true}))
	wantOK(t, op, "force-pushed main to origin")
	if op.Title != "Force-push main" {
		t.Errorf("title = %q", op.Title)
	}

	// A non-conflicting rebase succeeds.
	commit(t, w.a, "other.txt", "x\n", "a: unrelated")
	wantFailed(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "[rejected]")
	wantOK(t, mustOp(t)(w.m.Pull(ctx, PullOptions{WorktreePath: w.a, Rebase: true})), "")
	wantOK(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "pushed main to origin")
}

func TestPushEdgeCases(t *testing.T) {
	w := newWorld(t, Options{})
	ctx := context.Background()
	git(t, w.a, "switch", "-q", "--detach")
	wantFailed(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "detached")

	git(t, w.b, "remote", "remove", "origin")
	wantFailed(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.b})), "no remote named origin")

	for _, p := range []string{"", "relative/path", filepath.Join(w.a, "missing"), filepath.Join(w.a, "README")} {
		if _, err := w.m.Fetch(ctx, FetchOptions{WorktreePath: p}); !errors.Is(err, operation.ErrInvalidArgument) {
			t.Errorf("Fetch(%q) err = %v, want ErrInvalidArgument", p, err)
		}
	}
	// Not a git repository: the op fails with git's message.
	wantFailed(t, mustOp(t)(w.m.Fetch(ctx, FetchOptions{WorktreePath: t.TempDir()})), "not a git repository")
}

func TestEventsAndSnapshot(t *testing.T) {
	gate := make(chan struct{})
	fr := &fakeRunner{block: map[string]chan struct{}{"fetch": gate}}
	w := newWorld(t, Options{Runner: fr})
	sub := bus.Subscribe[operation.Event](w.bus, 16)
	defer sub.Close()
	ctx := context.Background()

	var wg sync.WaitGroup
	results := make([]operation.Op, 2)
	wg.Go(func() { results[0], _ = w.m.Fetch(ctx, FetchOptions{WorktreePath: w.a}) })
	first := next(t, sub)
	if first.Type != operation.Started || first.Op.Kind != operation.KindFetch || first.Op.State != operation.StateRunning {
		t.Fatalf("first event = %+v", first)
	}
	wg.Go(func() { results[1], _ = w.m.Push(ctx, PushOptions{WorktreePath: w.a}) })
	queued := next(t, sub)
	if queued.Type != operation.Queued || queued.Op.Kind != operation.KindPush {
		t.Fatalf("second event = %+v, want push queued behind fetch", queued)
	}
	snap := w.journal.Snapshot()
	if len(snap.Ops) != 2 || snap.Ops[0].State != operation.StateRunning || snap.Ops[1].State != operation.StateQueued {
		t.Fatalf("snapshot while running = %+v", snap.Ops)
	}
	close(gate)
	var types []operation.EventType
	var kinds []operation.Kind
	for range 3 {
		ev := next(t, sub)
		types = append(types, ev.Type)
		kinds = append(kinds, ev.Op.Kind)
	}
	if !slices.Equal(types, []operation.EventType{operation.Finished, operation.Started, operation.Finished}) || !slices.Equal(kinds, []operation.Kind{operation.KindFetch, operation.KindPush, operation.KindPush}) {
		t.Errorf("events = %v %v, want fetch finished, push started, push finished", types, kinds)
	}
	wg.Wait()
	snap = w.journal.Snapshot()
	if len(snap.Ops) != 2 || snap.Ops[0].ID != results[1].ID || snap.Ops[1].ID != results[0].ID {
		t.Errorf("finished snapshot = %+v, want push then fetch (newest first)", snap.Ops)
	}
}

func next(t *testing.T, sub *bus.Subscription[operation.Event]) operation.Event {
	t.Helper()
	select {
	case ev := <-sub.C():
		return ev
	case <-time.After(5 * time.Second):
		t.Fatal("no event")
		return operation.Event{}
	}
}

func TestTimeout(t *testing.T) {
	fr := &fakeRunner{block: map[string]chan struct{}{"fetch": make(chan struct{})}}
	w := newWorld(t, Options{Runner: fr, Timeouts: map[operation.Kind]time.Duration{operation.KindFetch: 50 * time.Millisecond}})
	op := mustOp(t)(w.m.Fetch(context.Background(), FetchOptions{WorktreePath: w.a}))
	wantFailed(t, op, "timed out after 50ms")
}

// The caller giving up does not cancel the op; Close does. The caller leaves only once
// the op has started: Fetch resolves the worktree (a real git probe) before it queues,
// and the op reaches the snapshot only when its lane starts it, so a caller deadline
// would race both.
func TestCallerLeavesThenClose(t *testing.T) {
	fr := &fakeRunner{block: map[string]chan struct{}{"fetch": make(chan struct{})}}
	w := newWorld(t, Options{Runner: fr})
	sub := bus.Subscribe[operation.Event](w.bus, 16)
	defer sub.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	errc := make(chan error, 1)
	go func() {
		_, err := w.m.Fetch(ctx, FetchOptions{WorktreePath: w.a})
		errc <- err
	}()
	if ev := next(t, sub); ev.Type != operation.Started || ev.Op.Kind != operation.KindFetch {
		t.Fatalf("first event = %+v, want fetch started", ev)
	}
	cancel()
	select {
	case err := <-errc:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v, want the caller's cancellation", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Fetch did not return after the caller cancelled")
	}
	if s := w.journal.Snapshot(); len(s.Ops) != 1 || s.Ops[0].State != operation.StateRunning {
		t.Fatalf("op should still run after the caller left: %+v", s.Ops)
	}

	_ = w.m.Close()
	if s := w.journal.Snapshot(); len(s.Ops) != 1 || s.Ops[0].State != operation.StateFailed || !strings.Contains(s.Ops[0].Summary, "shutting down") {
		t.Errorf("after Close: %+v", s.Ops)
	}
	if _, err := w.m.Fetch(context.Background(), FetchOptions{WorktreePath: w.a}); !errors.Is(err, operation.ErrClosed) {
		t.Errorf("Fetch after Close err = %v", err)
	}
}

func TestOutputCap(t *testing.T) {
	fr := &fakeRunner{reply: map[string]operation.Result{"fetch": {Combined: strings.Repeat("x", operation.MaxOutput*2)}}}
	w := newWorld(t, Options{Runner: fr})
	op := mustOp(t)(w.m.Fetch(context.Background(), FetchOptions{WorktreePath: w.a}))
	if len(op.Output) > operation.MaxOutput+64 || !strings.HasPrefix(op.Output, "…(truncated)") {
		t.Errorf("output len %d, prefix %q", len(op.Output), op.Output[:20])
	}
}

func TestGitHubSlug(t *testing.T) {
	w := newWorld(t, Options{})
	sub := filepath.Join(w.a, "sub")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	tests := []struct{ projectID, path, want string }{
		{"", w.a, "me/a"},
		{"", sub, "me/a"},
		{"ra", "", "me/a"},
		{"", w.b, ""},
		{"nope", "", ""},
	}
	for _, tt := range tests {
		if got := w.m.GitHubSlug(tt.projectID, tt.path); got != tt.want {
			t.Errorf("GitHubSlug(%q, %q) = %q, want %q", tt.projectID, tt.path, got, tt.want)
		}
	}
}

// A repository inside a registered checkout answers for itself: its own origin, whatever
// the project around it has. A folder of the checkout and a linked worktree are the
// project's.
func TestNestedRepositoryAnswersForItself(t *testing.T) {
	c := newCheckouts(t)
	pkg := filepath.Join(c.nested, "pkg")
	want := func(dir, slug string, localOnly bool) {
		t.Helper()
		if got := c.m.GitHubSlug("ra", dir); got != slug {
			t.Errorf("GitHubSlug(%s) = %q, want %q", dir, got, slug)
		}
		if got := c.m.LocalOnly("ra", dir); got != localOnly {
			t.Errorf("LocalOnly(%s) = %v, want %v", dir, got, localOnly)
		}
	}
	want(c.src, "me/a", false)
	want(c.inner, "me/a", false)
	want(c.submodule, "", false)
	want(pkg, "", false)
	git(t, c.nested, "remote", "add", "origin", "https://github.com/other/lib.git")
	want(pkg, "other/lib", false)
	c.projects.Put(project.Project{ID: "ra", Path: c.a, Name: "a", Worktrees: []project.Worktree{{ProjectID: "ra", Path: c.a, IsMain: true}}})
	want(c.src, "", true)
	want(pkg, "other/lib", false)
}

// ProjectFor resolves a path inside a worktree (the CLI's working directory) to the
// worktree's project, so a non-git project's subdirectory still reads as not git.
func TestProjectFor(t *testing.T) {
	w := newWorld(t, Options{})
	mkdir := func(p string) string {
		t.Helper()
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	sub := mkdir(filepath.Join(w.a, "cmd", "x"))
	plain := resolved(t, t.TempDir())
	plainSub := mkdir(filepath.Join(plain, "notes"))
	w.projects.Put(project.Project{ID: "rp", Path: plain, Name: "plain", Git: false,
		Worktrees: []project.Worktree{{ProjectID: "rp", Path: plain, IsMain: true}}})
	// A worktree nested inside another project's checkout: the longest one wins.
	nested := mkdir(filepath.Join(w.a, ".worktrees", "n"))
	nestedSub := mkdir(filepath.Join(nested, "pkg"))
	w.projects.Put(project.Project{ID: "rn", Path: nested, Name: "nested", Git: true,
		Worktrees: []project.Worktree{{ProjectID: "rn", Path: nested, IsMain: true}}})
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(w.a, link); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name, projectID, path string
		want                  string
	}{
		{"worktree", "", w.a, "ra"},
		{"subdirectory", "", sub, "ra"},
		{"through a symlink", "", filepath.Join(link, "cmd", "x"), "ra"},
		{"non-git project", "", plain, "rp"},
		{"non-git subdirectory", "", plainSub, "rp"},
		{"nested worktree", "", nested, "rn"},
		{"nested worktree subdirectory", "", nestedSub, "rn"},
		{"path wins over id", "rp", sub, "ra"},
		{"sibling with a shared prefix", "", w.a + "-other", ""},
		// The daemon's git.* and pr.* "outside every project" rule (GitOpsDeps.Outside).
		{"a directory no project contains", "", mkdir(filepath.Join(resolved(t, t.TempDir()), "sub")), ""},
		{"unregistered path falls back to id", "rp", w.b, "rp"},
		{"id only", "ra", "", "ra"},
		{"nothing", "", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r, ok := w.m.ProjectFor(tt.projectID, tt.path)
			if r.ID != tt.want || ok != (tt.want != "") {
				t.Errorf("ProjectFor(%q, %q) = %q, %v; want %q", tt.projectID, tt.path, r.ID, ok, tt.want)
			}
		})
	}
}

func TestLocalOnly(t *testing.T) {
	w := newWorld(t, Options{})
	local := resolved(t, t.TempDir())
	git(t, local, "init", "-q")
	commit(t, local, "README", "local\n", "initial")
	main := []project.Worktree{{ProjectID: "rl", Path: local, Branch: "main", IsMain: true}}
	w.projects.Put(project.Project{ID: "rl", Path: local, Name: "momentum", Worktrees: main})
	// Not reconciled yet (no worktrees) and failing to reconcile: remotes unknown.
	w.projects.Put(project.Project{ID: "pending", Path: "/nowhere/pending", Name: "pending"})
	w.projects.Put(project.Project{ID: "broken", Path: "/nowhere/broken", Name: "broken", Error: "gone",
		Worktrees: []project.Worktree{{ProjectID: "broken", Path: "/nowhere/broken", IsMain: true}}})

	tests := []struct {
		projectID, path string
		want            bool
	}{
		{"rl", "", true},
		{"", local, true},
		{"ra", local, true}, // the worktree path wins over the project id
		{"rl", w.a, false},
		{"ra", "", false},
		{"", w.b, false}, // unregistered: unknown, so not local-only
		{"nope", "", false},
		{"pending", "", false},
		{"broken", "", false},
		{"", "", false},
	}
	for _, tt := range tests {
		if got := w.m.LocalOnly(tt.projectID, tt.path); got != tt.want {
			t.Errorf("LocalOnly(%q, %q) = %v, want %v", tt.projectID, tt.path, got, tt.want)
		}
	}

	ctx := context.Background()
	ops := map[string]func() (operation.Op, error){
		"fetch": func() (operation.Op, error) { return w.m.Fetch(ctx, FetchOptions{WorktreePath: local}) },
		"pull":  func() (operation.Op, error) { return w.m.Pull(ctx, PullOptions{WorktreePath: local}) },
		"push":  func() (operation.Op, error) { return w.m.Push(ctx, PushOptions{WorktreePath: local}) },
		"job":   func() (operation.Op, error) { return w.m.Do(ctx, Job{Kind: operation.KindPROpen, WorktreePath: local}) },
	}
	for name, op := range ops {
		if _, err := op(); !errors.Is(err, ErrNoRemote) || !strings.Contains(err.Error(), "momentum: repository has no remote") {
			t.Errorf("%s: err = %v, want ErrNoRemote", name, err)
		}
	}
	if n := len(w.journal.Snapshot().Ops); n != 0 {
		t.Errorf("%d ops recorded, want none", n)
	}
}

// Git's advice for a branch that tracks one of another name starts with how to push to that
// one, here main. It is not passed on, not in the transcript either. What the user set for such
// branches still holds.
func TestPushOfABranchThatTracksAnother(t *testing.T) {
	for _, tt := range []struct{ name, key, value, pushed string }{
		{"by default", "", "", ""},
		{"simple", "push.default", "simple", ""},
		{"current", "push.default", "current", "feat"},
		{"upstream", "push.default", "upstream", "main"},
		{"a refspec", "remote.origin.push", "refs/heads/feat:refs/heads/mine", "mine"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWorld(t, Options{})
			git(t, w.a, "switch", "-q", "-c", "feat", "origin/main")
			commit(t, w.a, "f", "1\n", "feat: one")
			if tt.key != "" {
				git(t, w.a, "config", tt.key, tt.value)
			}
			op := mustOp(t)(w.m.Push(context.Background(), PushOptions{WorktreePath: w.a}))
			if tt.pushed != "" {
				wantOK(t, op, "")
				if got, want := git(t, w.origin, "rev-parse", tt.pushed), git(t, w.a, "rev-parse", "HEAD"); got != want {
					t.Errorf("origin's %s is %s, want %s", tt.pushed, got, want)
				}
				return
			}
			wantFailed(t, op, "feat tracks origin/main, a branch of another name, so nothing was pushed; to push it under its own name: git push -u origin feat")
			if strings.Contains(op.Output, "HEAD:main") {
				t.Errorf("transcript:\n%s", op.Output)
			}
		})
	}
}
