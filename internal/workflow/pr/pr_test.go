package pr

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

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

func commit(t *testing.T, dir, file, msg string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, file), []byte(msg+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", file)
	git(t, dir, "commit", "-q", "-m", msg)
}

var errExit = errors.New("exit status 1")

// fakeRunner answers gh and open, and the commands it has a reply for, and runs every other
// git command for real.
type fakeRunner struct {
	reply map[string]operation.Result // by key
	block map[string]chan struct{}    // by key

	mu    sync.Mutex
	calls []operation.Cmd
}

// key is the git subcommand ("push"), "gh pr <verb>", or the binary's base name.
func key(c operation.Cmd) string {
	switch base := filepath.Base(c.Name); base {
	case "git":
		return c.Args[0]
	case "gh":
		return strings.Join(append([]string{"gh"}, c.Args[:2]...), " ")
	default:
		return base
	}
}

func (f *fakeRunner) Run(ctx context.Context, c operation.Cmd) operation.Result {
	f.mu.Lock()
	f.calls = append(f.calls, c)
	gate := f.block[key(c)]
	res, canned := f.reply[key(c)]
	f.mu.Unlock()
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return operation.Result{ExitCode: -1, Err: ctx.Err()}
		}
	}
	if !canned && key(c) == c.Args[0] {
		return operation.ExecRunner{}.Run(ctx, c)
	}
	if res.Err != nil && res.ExitCode == 0 {
		res.ExitCode = 1
	}
	return res
}

// steps is what ran, but for git's read-only questions.
func (f *fakeRunner) steps() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, c := range f.calls {
		if k := key(c); !slices.Contains([]string{"rev-parse", "remote", "ls-remote", "merge-base"}, k) && !slices.Contains(c.Args, "--get") {
			out = append(out, c.String())
		}
	}
	return out
}

// fakeGitHub is the GitHub store, for the workflows and for gitops.
type fakeGitHub struct {
	prs []gh.PullRequest

	mu       sync.Mutex
	notified []string // "slug|branch"
	opened   []string // "slug#number"
	openErr  error
}

func (f *fakeGitHub) CachedPullRequests() []gh.PullRequest { return f.prs }

func (f *fakeGitHub) PullRequestOpened(_ context.Context, slug string, number int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.opened = append(f.opened, fmt.Sprintf("%s#%d", slug, number))
	return f.openErr
}

func (f *fakeGitHub) NotifyBranchChanged(_ context.Context, slug, branch string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.notified = append(f.notified, slug+"|"+branch)
}

// world is a clone of a bare origin, on main and registered as me/a, with the stores the
// workflows use over it.
type world struct {
	*fakeRunner
	dir      string
	projects *projecttest.Fake
	github   *fakeGitHub
	journal  *operation.Journal
	events   *bus.Subscription[operation.Event]
	git      *gitops.Manager
	prs      *Coordinator
}

func newWorld(t *testing.T, reply map[string]operation.Result, timeouts ...map[operation.Kind]time.Duration) *world {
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
	b := bus.New()
	w := &world{fakeRunner: &fakeRunner{reply: reply, block: map[string]chan struct{}{}}, dir: filepath.Join(root, "a"),
		projects: projecttest.New(b), github: &fakeGitHub{}, journal: operation.NewJournal(b, nil)}
	git(t, root, "init", "-q", "--bare", "origin.git")
	git(t, root, "clone", "-q", "origin.git", w.dir)
	commit(t, w.dir, "README", "initial")
	git(t, w.dir, "push", "-q", "-u", "origin", "main")
	w.register("me/a")
	w.events = bus.Subscribe[operation.Event](b, 16)
	o := gitops.Options{Journal: w.journal, Projects: w.projects, GitHub: w.github, Runner: w.fakeRunner}
	for _, d := range timeouts {
		o.Timeouts = d
	}
	w.git = gitops.New(o)
	desk := desktop.New(desktop.Options{Journal: w.journal, Root: root})
	w.prs = New(Options{Git: w.git, GitHub: w.github, Desktop: desk, Gh: "gh"})
	t.Cleanup(func() { _ = w.git.Close(); _ = desk.Close(); w.events.Close() })
	return w
}

func (w *world) register(slug string) {
	w.projects.Put(project.Project{ID: "ra", Path: w.dir, Name: "a", GitHubSlug: slug, Remotes: []string{"origin"},
		Worktrees: []project.Worktree{{ProjectID: "ra", Path: w.dir, Branch: "main", IsMain: true}}})
}

// onFeat checks out a new branch with one commit.
func (w *world) onFeat(t *testing.T) *world {
	t.Helper()
	git(t, w.dir, "switch", "-q", "-c", "feat")
	commit(t, w.dir, "f.txt", "feat: add thing")
	return w
}

func (w *world) next(t *testing.T) operation.Event {
	t.Helper()
	select {
	case ev := <-w.events.C():
		return ev
	case <-time.After(5 * time.Second):
		t.Fatal("no event")
		return operation.Event{}
	}
}

// wantEvents checks that the bus carried op as one operation that started and finished.
func (w *world) wantEvents(t *testing.T, op operation.Op) {
	t.Helper()
	for _, want := range []operation.EventType{operation.Started, operation.Finished} {
		if ev := w.next(t); ev.Type != want || ev.Op.ID != op.ID || ev.Op.Kind != op.Kind {
			t.Errorf("event = %+v, want type %d of %s", ev, want, op.ID)
		}
	}
	select {
	case ev := <-w.events.C():
		t.Errorf("one more event: %+v", ev)
	default:
	}
}

// wantAfter waits for what follows the operations, and checks whom they told.
func (w *world) wantAfter(t *testing.T, projects, github []string) {
	t.Helper()
	_ = w.git.Close()
	if !slices.Equal(w.projects.Calls, projects) {
		t.Errorf("project calls = %q, want %q", w.projects.Calls, projects)
	}
	if !slices.Equal(w.github.notified, github) {
		t.Errorf("GitHub was told of %q, want %q", w.github.notified, github)
	}
}

// done(t)(workflow(...)) fails the test on an error and returns the op.
func done(t *testing.T) func(operation.Op, error) operation.Op {
	return func(op operation.Op, err error) operation.Op {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return op
	}
}

func wantOp(t *testing.T, op operation.Op, ok bool, summary, url string) {
	t.Helper()
	if op.OK() != ok || op.Summary != summary || op.URL != url {
		t.Errorf("op ok=%v summary=%q url=%q\nwant ok=%v %q %q\n%s", op.OK(), op.Summary, op.URL, ok, summary, url, op.Output)
	}
}

const prURL42 = "https://github.com/me/a/pull/42"

var track = []string{"git config --replace-all branch.feat.remote origin", "git config --replace-all branch.feat.merge refs/heads/feat"}

func TestCreate(t *testing.T) {
	tests := []struct {
		name    string
		opts    CreateOptions
		gh      operation.Result
		summary string
		args    string // gh's, after "pr create --head feat"
	}{
		{
			name:    "defaults: title from last commit, empty body",
			gh:      operation.Result{Stdout: "\n" + prURL42 + "\n", Combined: "Creating pull request\n" + prURL42 + "\n"},
			summary: "created pull request #42",
			args:    "--title 'feat: add thing' --body '' --repo me/a",
		},
		{
			name:    "draft with title, body and base",
			opts:    CreateOptions{Title: " My PR ", Body: "Details", Draft: true, Base: "develop"},
			gh:      operation.Result{Stdout: prURL42 + "\n"},
			summary: "created draft pull request #42",
			args:    "--title 'My PR' --body Details --draft --base develop --repo me/a",
		},
		{
			name:    "already exists is success",
			gh:      operation.Result{Combined: "a pull request for branch \"feat\" into branch \"main\" already exists:\n" + prURL42 + "\n", Err: errExit},
			summary: "pull request #42 already exists",
			args:    "--title 'feat: add thing' --body '' --repo me/a",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := newWorld(t, map[string]operation.Result{"gh pr create": tt.gh}).onFeat(t)
			w.github.openErr = errors.New("offline") // which fails nothing
			tt.opts.WorktreePath = w.dir
			op := done(t)(w.prs.Create(t.Context(), tt.opts))
			wantOp(t, op, true, tt.summary, prURL42)
			if op.Title != "Create PR for feat" || op.Branch != "feat" || op.ProjectID != "ra" || op.Kind != operation.KindPRCreate {
				t.Errorf("op = %+v", op)
			}
			// The branch was pushed (with upstream) before gh ran.
			want := slices.Concat([]string{"git push origin feat"}, track, []string{"gh pr create --head feat " + tt.args})
			if tt.opts.Title == "" {
				want = slices.Insert(want, 0, "git log -1 --format=%s")
			}
			if got := w.steps(); !slices.Equal(got, want) {
				t.Errorf("ran %q\nwant %q", got, want)
			}
			if got := git(t, w.dir, "rev-parse", "--abbrev-ref", "feat@{upstream}"); got != "origin/feat" {
				t.Errorf("upstream = %q", got)
			}
			if !strings.Contains(op.Output, "$ git push origin feat\n") || !strings.Contains(op.Output, "$ gh pr create") {
				t.Errorf("transcript:\n%s", op.Output)
			}
			w.wantEvents(t, op)
			w.wantAfter(t, []string{"AfterOperation " + w.dir}, []string{"me/a|feat"})
			if got := w.github.opened; !slices.Equal(got, []string{"me/a#42"}) {
				t.Errorf("listed %q, want the pull request once", got)
			}
		})
	}
}

// What ran, what is reported and who is told when creating stops at each of its steps.
func TestCreateFails(t *testing.T) {
	const noCommits = "GraphQL: No commits between main and feat (createPullRequest)"
	refused := map[string]operation.Result{"gh pr create": {Combined: "pull request create failed: " + noCommits + "\n", Err: errExit}}
	create := "gh pr create --head feat --title T --body '' --repo me/a"
	tests := []struct {
		name    string
		title   string
		reply   map[string]operation.Result
		prepare func(t *testing.T, dir string)
		summary string
		steps   []string
		pushed  bool
		told    []string
	}{
		{
			name:    "detached",
			prepare: func(t *testing.T, dir string) { git(t, dir, "switch", "-q", "--detach") },
			summary: "HEAD is detached: check out a branch first",
		},
		{
			name: "no title, and a commit without a subject",
			prepare: func(t *testing.T, dir string) {
				git(t, dir, "commit", "-q", "--allow-empty", "--allow-empty-message", "-m", "")
			},
			summary: "no title given and HEAD has no commit subject",
			steps:   []string{"git log -1 --format=%s"},
		},
		{
			name:    "the push is refused",
			title:   "T",
			reply:   map[string]operation.Result{"push": {Combined: "fatal: could not read from remote\n", Err: errExit}},
			summary: "could not read from remote",
			steps:   []string{"git push origin feat"},
		},
		{
			name:    "creating is refused after the push",
			title:   "T",
			reply:   refused,
			summary: "pushed feat to origin (new branch), but creating the pull request failed: " + noCommits,
			steps:   slices.Concat([]string{"git push origin feat"}, track, []string{create}),
			pushed:  true,
			told:    []string{"me/a|feat"},
		},
		{
			name:    "creating is refused with nothing to push",
			title:   "T",
			reply:   refused,
			prepare: func(t *testing.T, dir string) { git(t, dir, "push", "-q", "-u", "origin", "feat") },
			summary: "pull request create failed: " + noCommits,
			steps:   []string{"git push", create},
			pushed:  true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := newWorld(t, tt.reply).onFeat(t)
			if tt.prepare != nil {
				tt.prepare(t, w.dir)
			}
			op := done(t)(w.prs.Create(t.Context(), CreateOptions{WorktreePath: w.dir, Title: tt.title}))
			wantOp(t, op, false, tt.summary, "")
			if got := w.steps(); !slices.Equal(got, tt.steps) {
				t.Errorf("ran %q\nwant %q", got, tt.steps)
			}
			if got := git(t, w.dir, "ls-remote", "origin", "feat") != ""; got != tt.pushed {
				t.Errorf("origin has feat = %v, want %v", got, tt.pushed)
			}
			w.wantEvents(t, op)
			w.wantAfter(t, []string{"AfterOperation " + w.dir}, tt.told)
		})
	}
}

// Commits that nobody reviewed never land on the base or the default branch: on one of those
// creating is refused before anything is pushed.
func TestCreateOnTheBaseBranch(t *testing.T) {
	const first = "nothing was pushed. Make a branch for your commits first (git switch -c <name>), then create the pull request"
	release := func(t *testing.T, dir string) { git(t, dir, "push", "-q", "origin", "main:release") }
	tests := []struct {
		name    string
		base    string
		prepare func(t *testing.T, dir string)
		summary string // "" when it is created
	}{
		{name: "on the default branch", summary: "you are on main, the default branch: " + first,
			prepare: func(t *testing.T, dir string) { commit(t, dir, "x", "unreviewed") }},
		{name: "on the default branch, named as the base", base: "main", summary: "you are on main, the default branch: " + first,
			prepare: func(t *testing.T, dir string) { commit(t, dir, "x", "unreviewed") }},
		{name: "on another base", base: "release", summary: "you are on release, the base branch: " + first,
			prepare: func(t *testing.T, dir string) {
				release(t, dir)
				git(t, dir, "switch", "-q", "-c", "release", "--no-track")
				commit(t, dir, "x", "unreviewed")
			}},
		{name: "on the default branch into another, with commits of its own", base: "release",
			summary: "you are on main, the default branch, with commits that origin does not have: " + first,
			prepare: func(t *testing.T, dir string) { release(t, dir); commit(t, dir, "x", "unreviewed") }},
		{name: "the default branch as origin has it, into another", base: "release", prepare: release},
		{name: "on what became the default branch on origin since", summary: "you are on trunk, the default branch: " + first,
			prepare: func(t *testing.T, dir string) {
				git(t, dir, "switch", "-q", "-c", "trunk")
				git(t, dir, "push", "-q", "-u", "origin", "trunk")
				git(t, filepath.Join(dir, "..", "origin.git"), "symbolic-ref", "HEAD", "refs/heads/trunk")
				commit(t, dir, "x", "unreviewed")
			}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := newWorld(t, map[string]operation.Result{"gh pr create": {Stdout: prURL42 + "\n"}})
			tt.prepare(t, w.dir)
			before := git(t, w.dir, "ls-remote", "origin")
			op := done(t)(w.prs.Create(t.Context(), CreateOptions{WorktreePath: w.dir, Title: "T", Base: tt.base}))
			if tt.summary == "" {
				wantOp(t, op, true, "created pull request #42", prURL42)
			} else {
				wantOp(t, op, false, tt.summary, "")
				if got := w.steps(); len(got) != 0 {
					t.Errorf("ran %q", got)
				}
			}
			if after := git(t, w.dir, "ls-remote", "origin"); after != before {
				t.Errorf("origin was\n%s\nand is\n%s", before, after)
			}
		})
	}
}

// A branch made with `git switch -c feat origin/main` tracks main. It is pushed under its own
// name, whatever push.default makes of that.
func TestCreateFromABranchThatTracksItsBase(t *testing.T) {
	for _, pushDefault := range []string{"", "upstream", "current", "matching", "nothing"} {
		for _, tracking := range []string{"known here", "pruned here"} {
			t.Run(pushDefault+", "+tracking, func(t *testing.T) {
				w := newWorld(t, map[string]operation.Result{"gh pr create": {Stdout: prURL42 + "\n"}})
				git(t, w.dir, "switch", "-q", "-c", "feat", "origin/main")
				commit(t, w.dir, "f.txt", "feat: add thing")
				if pushDefault != "" {
					git(t, w.dir, "config", "push.default", pushDefault)
				}
				if tracking != "known here" {
					git(t, w.dir, "update-ref", "-d", "refs/remotes/origin/main")
				}
				main := git(t, w.dir, "ls-remote", "origin", "refs/heads/main")
				op := done(t)(w.prs.Create(t.Context(), CreateOptions{WorktreePath: w.dir}))
				wantOp(t, op, true, "created pull request #42", prURL42)
				if got := git(t, w.dir, "ls-remote", "origin", "refs/heads/main"); got != main {
					t.Errorf("origin's main was %s and is %s", main, got)
				}
				if got, want := git(t, w.dir, "ls-remote", "origin", "refs/heads/feat"), git(t, w.dir, "rev-parse", "HEAD")+"\trefs/heads/feat"; got != want {
					t.Errorf("origin's feat is %q, want %q", got, want)
				}
				if got := git(t, w.dir, "rev-parse", "--abbrev-ref", "feat@{upstream}"); got != "origin/feat" {
					t.Errorf("upstream = %q", got)
				}
				w.wantAfter(t, []string{"AfterOperation " + w.dir}, []string{"me/a|feat"})
			})
		}
	}
}

// When gh cannot say whether GitHub created the pull request, it is looked for, once, and
// never asked for again.
func TestCreateUnclear(t *testing.T) {
	const (
		pushed = "pushed feat to origin (new branch), but creating the pull request failed: "
		create = "gh pr create --head feat --title T --body '' --base dev --repo me/a"
		look   = "gh pr list --head feat --json url,isCrossRepository --jq 'first(.[] | select(.isCrossRepository | not) | .url)' --base dev --repo me/a"
	)
	lost := operation.Result{Combined: "pull request create failed: HTTP 502: Bad Gateway (https://api.github.com/graphql)\n", Err: errExit}
	found := operation.Result{Stdout: prURL42 + "\n"}
	tests := []struct {
		name    string
		reply   map[string]operation.Result
		hangs   bool // gh pr create does not answer
		ok      bool
		summary string
	}{
		{
			name: "found", reply: map[string]operation.Result{"gh pr create": lost, "gh pr list": found}, ok: true,
			summary: "pull request #42 is open, although gh pr create reported: HTTP 502: Bad Gateway (https://api.github.com/graphql)",
		},
		{
			name: "not found", reply: map[string]operation.Result{"gh pr create": lost},
			summary: pushed + "HTTP 502: Bad Gateway (https://api.github.com/graphql); GitHub has no open pull request for feat",
		},
		{
			name: "looking fails", reply: map[string]operation.Result{"gh pr create": lost, "gh pr list": {Combined: "unexpected EOF\n", Err: errExit}},
			summary: pushed + "HTTP 502: Bad Gateway (https://api.github.com/graphql); it may exist all the same: looking for it failed (unexpected EOF)",
		},
		{
			name: "a GraphQL error that is no answer", reply: map[string]operation.Result{"gh pr list": found,
				"gh pr create": {Combined: "pull request create failed: GraphQL: Something went wrong while executing your query.\n", Err: errExit}}, ok: true,
			summary: "pull request #42 is open, although gh pr create reported: GraphQL: Something went wrong while executing your query.",
		},
		{
			name: "timeout, found", reply: map[string]operation.Result{"gh pr list": found}, hangs: true, ok: true,
			summary: "pull request #42 is open, although gh pr create reported: no answer in time",
		},
		{
			name: "timeout, not found", hangs: true,
			summary: pushed + "no answer in time; GitHub has no open pull request for feat",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var timeouts []map[operation.Kind]time.Duration
			if tt.hangs {
				timeouts = append(timeouts, map[operation.Kind]time.Duration{operation.KindPRCreate: lookTime + 50*time.Millisecond})
			}
			w := newWorld(t, tt.reply, timeouts...).onFeat(t)
			if tt.hangs {
				w.block["gh pr create"] = make(chan struct{})
			}
			url := ""
			if tt.ok {
				url = prURL42
			}
			op := done(t)(w.prs.Create(t.Context(), CreateOptions{WorktreePath: w.dir, Title: "T", Base: "dev"}))
			wantOp(t, op, tt.ok, tt.summary, url)
			if got, want := w.steps(), slices.Concat([]string{"git push origin feat"}, track, []string{create, look}); !slices.Equal(got, want) {
				t.Errorf("ran %q\nwant %q", got, want)
			}
			w.wantEvents(t, op)
			w.wantAfter(t, []string{"AfterOperation " + w.dir}, []string{"me/a|feat"})
		})
	}
}

// A caller that leaves while the pull request is created changes nothing: the operation
// finishes once, and GitHub is told.
func TestCallerLeaves(t *testing.T) {
	w := newWorld(t, map[string]operation.Result{"gh pr create": {Stdout: prURL42 + "\n"}}).onFeat(t)
	gate := make(chan struct{})
	w.block["gh pr create"] = gate
	ctx, leave := context.WithCancel(t.Context())
	errc := make(chan error, 1)
	go func() {
		_, err := w.prs.Create(ctx, CreateOptions{WorktreePath: w.dir, Title: "T"})
		errc <- err
	}()
	if ev := w.next(t); ev.Type != operation.Started {
		t.Fatalf("event = %+v, want started", ev)
	}
	leave()
	if err := <-errc; !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v, want the caller's cancellation", err)
	}
	close(gate)
	ev := w.next(t)
	if ev.Type != operation.Finished {
		t.Fatalf("event = %+v, want finished", ev)
	}
	wantOp(t, ev.Op, true, "created pull request #42", prURL42)
	w.wantAfter(t, []string{"AfterOperation " + w.dir}, []string{"me/a|feat"})
	if ops := w.journal.Snapshot().Ops; len(ops) != 1 {
		t.Errorf("ops = %+v, want the one", ops)
	}
}

func cached(number int, at time.Time) gh.PullRequest {
	return gh.PullRequest{Repo: "Me/A", HeadRef: "main", Number: number, State: gh.PullRequestOpen, UpdatedAt: at,
		URL: "https://github.com/me/a/pull/42"}
}

// A pull request the GitHub store has is opened without a git or gh process; another one
// is asked for. Both are one operation in the checkout, the launch included.
func TestOpen(t *testing.T) {
	const view = "gh pr view main --json url,number --jq .url --repo me/a"
	found := operation.Result{Stdout: prURL42 + "\n", Combined: prURL42 + "\n"}
	tests := []struct {
		name    string
		cached  []gh.PullRequest
		reply   map[string]operation.Result
		failed  bool
		summary string
		url     string
		steps   []string
		output  string
	}{
		{
			name: "cached", cached: []gh.PullRequest{cached(42, time.Time{})},
			summary: "opened pull request #42", url: prURL42, steps: []string{"open " + prURL42},
			output: "# cached open pull request #42: " + prURL42 + "\n$ open " + prURL42 + "\n",
		},
		{
			name: "not cached", reply: map[string]operation.Result{"gh pr view": found},
			summary: "opened pull request #42", url: prURL42, steps: []string{view, "open " + prURL42},
			output: "$ " + view + "\n" + prURL42 + "\n$ open " + prURL42 + "\n",
		},
		{
			name: "none", reply: map[string]operation.Result{"gh pr view": {Combined: "no pull requests found for branch \"main\"\n", Err: errExit}},
			failed: true, summary: "no pull requests found for branch \"main\"", steps: []string{view},
			output: "$ " + view + "\nno pull requests found for branch \"main\"\n(exit 1)\n",
		},
		{
			name: "no URL", failed: true, summary: "gh returned no pull request URL", steps: []string{view}, output: "$ " + view + "\n",
		},
		{
			name: "the browser does not start", cached: []gh.PullRequest{cached(42, time.Time{})},
			reply:  map[string]operation.Result{"open": {Combined: "No application knows how to open URL\n", Err: errExit}},
			failed: true, summary: "No application knows how to open URL", url: prURL42, steps: []string{"open " + prURL42},
			output: "# cached open pull request #42: " + prURL42 + "\n$ open " + prURL42 + "\nNo application knows how to open URL\n(exit 1)\n",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := newWorld(t, tt.reply)
			w.github.prs = tt.cached
			src := filepath.Join(w.dir, "src")
			if err := os.Mkdir(src, 0o755); err != nil {
				t.Fatal(err)
			}
			op := done(t)(w.prs.Open(t.Context(), src))
			wantOp(t, op, !tt.failed, tt.summary, tt.url)
			if op.Title != "Open PR for main" || op.Kind != operation.KindPROpen || op.ProjectID != "ra" || op.WorktreePath != src || op.Output != tt.output {
				t.Errorf("op = %+v, want the transcript\n%s", op, tt.output)
			}
			if got := w.steps(); !slices.Equal(got, tt.steps) {
				t.Errorf("ran %q\nwant %q", got, tt.steps)
			}
			if n := len(w.calls); n != len(tt.steps) {
				t.Errorf("%d processes, want %d", n, len(tt.steps))
			}
			for _, c := range w.calls {
				if c.Dir != src {
					t.Errorf("%s ran in %s, want %s", c, c.Dir, src)
				}
			}
			w.wantEvents(t, op)
			w.wantAfter(t, nil, nil)
		})
	}
}

func TestOpenDetached(t *testing.T) {
	w := newWorld(t, nil)
	w.github.prs = []gh.PullRequest{cached(42, time.Time{})}
	git(t, w.dir, "switch", "-q", "--detach")
	wantOp(t, done(t)(w.prs.Open(t.Context(), w.dir)), false, "HEAD is detached: check out a branch first", "")
	if len(w.calls) != 0 {
		t.Errorf("ran %q", w.calls)
	}
}

// nest makes a repository of its own in the registered checkout, with a commit on main, and
// its origin at url, if any. What is pushed goes to a directory.
func (w *world) nest(t *testing.T, url string) string {
	t.Helper()
	dir, origin := filepath.Join(w.dir, "vendor", "lib"), filepath.Join(filepath.Dir(w.dir), "lib.git")
	git(t, w.dir, "init", "-q", "--bare", origin)
	git(t, w.dir, "init", "-q", dir)
	commit(t, dir, "README", "lib")
	if url != "" {
		git(t, dir, "remote", "add", "origin", url)
		git(t, dir, "config", "remote.origin.pushurl", origin)
	}
	return dir
}

// The pull request is the checkout's own repository's, not that of the registered project
// the checkout lies in: not its slug, nor a pull request of its branch of the same name.
func TestNestedRepository(t *testing.T) {
	const libURL = "https://github.com/other/lib/pull/7"
	reply := map[string]operation.Result{"gh pr view": {Stdout: libURL + "\n"}, "gh pr create": {Stdout: libURL + "\n"},
		"ls-remote": {Stdout: "ref: refs/heads/main\tHEAD\n"}}
	for _, localOuter := range []bool{false, true} {
		w := newWorld(t, reply)
		outer := cached(42, time.Time{})
		outer.HeadRef = "feat"
		w.github.prs = []gh.PullRequest{outer}
		if localOuter { // the project around it has no remote: that is not about this one
			w.projects.Put(project.Project{ID: "ra", Path: w.dir, Name: "a", Worktrees: []project.Worktree{{ProjectID: "ra", Path: w.dir, IsMain: true}}})
		}
		dir := w.nest(t, "git@github.com:other/lib.git")
		git(t, dir, "switch", "-q", "-c", "feat")
		wantOp(t, done(t)(w.prs.Create(t.Context(), CreateOptions{WorktreePath: dir, Title: "T"})), true, "created pull request #7", libURL)
		wantOp(t, done(t)(w.prs.Open(t.Context(), dir)), true, "opened pull request #7", libURL)
		want := []string{"git push origin feat", "git config --replace-all branch.feat.remote origin", "git config --replace-all branch.feat.merge refs/heads/feat",
			"gh pr create --head feat --title T --body '' --repo other/lib",
			"gh pr view feat --json url,number --jq .url --repo other/lib", "open " + libURL}
		if got := w.steps(); !slices.Equal(got, want) {
			t.Errorf("ran %q\nwant %q", got, want)
		}
		_ = w.git.Close()
		if got := w.github.notified; !slices.Equal(got, []string{"other/lib|feat"}) {
			t.Errorf("GitHub was told of %q", got)
		}
	}
}

// A checkout whose origin is not on GitHub has no pull requests: refused before the push,
// instead of leaving gh to guess a repository.
func TestNotOnGitHub(t *testing.T) {
	const refusal = "this repository is not on GitHub: its origin is no github.com repository"
	for name, checkout := range map[string]func(*world) string{
		"a nested repository without an origin": func(w *world) string { return w.nest(t, "") },
		"a nested repository of another host":   func(w *world) string { return w.nest(t, "https://gitlab.com/other/lib.git") },
		"the project itself":                    func(w *world) string { w.register(""); return w.dir },
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t, nil)
			dir := checkout(w)
			wantOp(t, done(t)(w.prs.Create(t.Context(), CreateOptions{WorktreePath: dir, Title: "T"})), false, refusal, "")
			wantOp(t, done(t)(w.prs.Open(t.Context(), dir)), false, refusal, "")
			if got := w.steps(); len(got) != 0 {
				t.Errorf("ran %q", got)
			}
		})
	}
}

// A linked worktree the project store has not seen yet is still the project's repository.
func TestUnseenLinkedWorktree(t *testing.T) {
	w := newWorld(t, map[string]operation.Result{"gh pr view": {Stdout: prURL42 + "\n"}})
	dir := filepath.Join(w.dir, ".worktrees", "x")
	git(t, w.dir, "worktree", "add", "-q", "-b", "x", dir)
	wantOp(t, done(t)(w.prs.Open(t.Context(), dir)), true, "opened pull request #42", prURL42)
	if got := w.steps(); got[0] != "gh pr view x --json url,number --jq .url --repo me/a" {
		t.Errorf("ran %q", got)
	}
}

// Both wait for the checkout like its git operations, and creating holds it until gh is
// done: a push asked for meanwhile comes after.
func TestTakesTurnsInTheCheckout(t *testing.T) {
	w := newWorld(t, map[string]operation.Result{"gh pr create": {Stdout: prURL42 + "\n"}}).onFeat(t)
	gate := make(chan struct{})
	w.block["gh pr create"] = gate
	var wg sync.WaitGroup
	start := func(f func()) operation.Event {
		wg.Go(f)
		return w.next(t)
	}
	if ev := start(func() { _, _ = w.prs.Create(t.Context(), CreateOptions{WorktreePath: w.dir, Title: "T"}) }); ev.Type != operation.Started {
		t.Fatalf("event = %+v, want create started", ev)
	}
	if ev := start(func() { _, _ = w.git.Push(t.Context(), gitops.PushOptions{WorktreePath: w.dir}) }); ev.Type != operation.Queued || ev.Op.Kind != operation.KindPush {
		t.Fatalf("event = %+v, want the push queued", ev)
	}
	if ev := start(func() { _, _ = w.prs.Open(t.Context(), w.dir) }); ev.Type != operation.Queued || ev.Op.Kind != operation.KindPROpen {
		t.Fatalf("event = %+v, want open queued", ev)
	}
	close(gate)
	var got []operation.Kind
	for range 5 {
		if ev := w.next(t); ev.Type == operation.Finished {
			got = append(got, ev.Op.Kind)
		}
	}
	wg.Wait()
	if want := []operation.Kind{operation.KindPRCreate, operation.KindPush, operation.KindPROpen}; !slices.Equal(got, want) {
		t.Errorf("finished %v, want %v", got, want)
	}
}

func TestRefused(t *testing.T) {
	w := newWorld(t, nil)
	w.projects.Put(project.Project{ID: "ra", Path: w.dir, Name: "a", Worktrees: []project.Worktree{{ProjectID: "ra", Path: w.dir, IsMain: true}}})
	for _, tt := range []struct {
		path string
		want error
	}{{w.dir, gitops.ErrNoRemote}, {"relative", operation.ErrInvalidArgument}} {
		if _, err := w.prs.Create(t.Context(), CreateOptions{WorktreePath: tt.path}); !errors.Is(err, tt.want) {
			t.Errorf("Create(%s): err = %v, want %v", tt.path, err, tt.want)
		}
		if _, err := w.prs.Open(t.Context(), tt.path); !errors.Is(err, tt.want) {
			t.Errorf("Open(%s): err = %v, want %v", tt.path, err, tt.want)
		}
	}
	if n := len(w.journal.Snapshot().Ops); n != 0 {
		t.Errorf("%d operations recorded, want none", n)
	}
}

func TestOpenPullRequest(t *testing.T) {
	t0 := time.Unix(1_700_000_000, 0)
	pull := func(branch string, n int, at time.Duration, edit func(*gh.PullRequest)) gh.PullRequest {
		p := cached(n, t0.Add(at))
		p.Repo, p.HeadRef = "acme/app", branch
		if edit != nil {
			edit(&p)
		}
		return p
	}
	state := func(s gh.PullRequestState) func(*gh.PullRequest) { return func(p *gh.PullRequest) { p.State = s } }
	prs := []gh.PullRequest{
		pull("feat/a", 10, time.Hour, state(gh.PullRequestMerged)),
		pull("feat/a", 11, time.Hour, state(gh.PullRequestClosed)),
		pull("feat/a", 12, 2*time.Hour, func(p *gh.PullRequest) { p.IsCrossRepository = true }),
		pull("feat/a", 13, 0, nil),
		pull("feat/a", 14, 10*time.Minute, nil),
		pull("feat/closed", 15, 0, state(gh.PullRequestClosed)),
		pull("feat/tie", 16, 0, nil),
		pull("feat/tie", 18, 0, nil),
		pull("feat/tie", 17, 0, nil),
	}
	tests := []struct {
		name, slug, branch string
		want               int // 0: none
	}{
		{"the newest open one, whatever the slug's case; no fork's", "Acme/App", "feat/a", 14},
		{"the highest number of those updated at once", "acme/app", "feat/tie", 18},
		{"only a closed one", "acme/app", "feat/closed", 0},
		{"unknown branch", "acme/app", "feat/none", 0},
		{"another repository", "other/app", "feat/a", 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if p, ok := openPullRequest(prs, tt.slug, tt.branch); p.Number != tt.want || ok != (tt.want != 0) {
				t.Errorf("openPullRequest(%q, %q) = #%d, %v, want #%d", tt.slug, tt.branch, p.Number, ok, tt.want)
			}
		})
	}
}

func TestFindURL(t *testing.T) {
	tests := []struct{ out, url, num string }{
		{"https://github.com/o/r/pull/12\n", "https://github.com/o/r/pull/12", "12"},
		{"a pull request for branch \"x\" into branch \"main\" already exists:\nhttps://github.com/o/r/pull/7\n", "https://github.com/o/r/pull/7", "7"},
		{"Creating pull request for x into main in o/r\n\nhttps://github.com/o/r/pull/3\n", "https://github.com/o/r/pull/3", "3"},
		{"no url here", "", ""},
	}
	for _, tt := range tests {
		if u, n := findURL(tt.out); u != tt.url || n != tt.num {
			t.Errorf("findURL(%q) = %q, %q; want %q, %q", tt.out, u, n, tt.url, tt.num)
		}
	}
}
