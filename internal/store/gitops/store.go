package gitops

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Bounds on what runs after an operation.
const (
	// SettleTimeout is how long an operation that has done its work is still shown as running
	// while the project store reads what it changed, so that whoever sees it finished also
	// sees what it did. Reading takes a few git commands one after another, of which `git
	// status` is the slowest: 0.05 s in a checkout of 7,600 files, 0.2 s in one of 100,000
	// (0.4 s the first time). 5 s is for a machine that is busy with a dozen other things,
	// and still short beside the network's part of an operation. Past it the operation
	// finishes all the same, and the read goes on.
	SettleTimeout = 5 * time.Second
	// RefreshTimeout bounds the read of what an operation changed.
	RefreshTimeout = 30 * time.Second
	// GitHubNotifyTimeout bounds the post-op GitHub notification.
	GitHubNotifyTimeout = 5 * time.Second
)

// DefaultTimeouts bound each kind of operation, from start to finish.
var DefaultTimeouts = map[operation.Kind]time.Duration{
	operation.KindFetch:    3 * time.Minute,
	operation.KindPull:     3 * time.Minute,
	operation.KindPush:     3 * time.Minute,
	operation.KindPRCreate: 3 * time.Minute,
	operation.KindPROpen:   time.Minute,
}

// Options configures New.
type Options struct {
	// Journal records the operations. Required.
	Journal *operation.Journal
	// Projects maps paths to projects and reads again what an operation changed. May be nil
	// (no project ids, slugs or refreshes).
	Projects Projects
	// GitHub is told of pushed branches. Optional.
	GitHub GitHub
	Log    *slog.Logger
	// Runner runs processes. Default operation.ExecRunner{}.
	Runner operation.Runner
	// Repos makes the git commands that change what linked worktrees share take turns
	// with the project store's. Default: Locks of the store's own.
	Repos *repolock.Locks
	// Workers bounds operations running at once across checkouts. Default
	// operation.DefaultWorkers.
	Workers int
	// Timeouts override DefaultTimeouts per kind.
	Timeouts map[operation.Kind]time.Duration
	// Git is the executable. Default: "git" from PATH.
	Git string
}

// Manager is the daemon's Store.
type Manager struct {
	opts Options
	log  *slog.Logger
	exec *operation.Executor
	ctx  context.Context // cancelled by Close: ends what runs beside and after the operations
	stop context.CancelFunc
	bg   sync.WaitGroup // post-op refreshes and notifications
	// after is time.After; a test's says when SettleTimeout has passed.
	after func(time.Duration) <-chan time.Time
}

var _ Store = (*Manager)(nil)

// New returns a Manager. Close stops it.
func New(o Options) *Manager {
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Runner == nil {
		o.Runner = operation.ExecRunner{}
	}
	if o.Repos == nil {
		o.Repos = repolock.New()
	}
	if o.Git == "" {
		o.Git = "git"
	}
	ctx, stop := context.WithCancel(context.Background())
	timeouts := maps.Clone(DefaultTimeouts)
	maps.Copy(timeouts, o.Timeouts)
	return &Manager{opts: o, log: o.Log, ctx: ctx, stop: stop, after: time.After, exec: operation.NewExecutor(operation.ExecutorOptions{
		Journal: o.Journal, Log: o.Log, Runner: o.Runner, Workers: o.Workers, Timeouts: timeouts,
		// The operations of each checkout are in its row.
		Follow: "worktree.list",
	})}
}

// Close rejects new operations, kills running ones, and waits for all of them to finish.
func (m *Manager) Close() error {
	m.stop()
	m.exec.Close()
	m.bg.Wait()
	return nil
}

// Busy implements Store.
func (m *Manager) Busy(dir string) bool { return m.exec.Busy(Checkout(dir)) }

// target is where an operation runs, resolved against the project snapshot.
type target struct {
	path         string // symlinks resolved (may be a subdirectory inside worktreePath)
	worktreePath string // matched registered worktree root from snapshot (empty if unregistered)
	project      project.Project
	own          bool   // path is in no registered repository: the project, if any, is only around it
	branch       string // from the snapshot, or read from HEAD when resolved with needBranch
}

// resolvePath validates worktreePath and looks up its registered project/worktree from
// the in-memory project snapshot without executing any subprocesses.
func (m *Manager) resolvePath(worktreePath string) (target, project.Worktree, bool, error) {
	p, err := operation.Directory(worktreePath)
	if err != nil {
		return target{}, project.Worktree{}, false, err
	}
	t := target{path: p, own: true}
	var wt project.Worktree
	var found bool
	if r, w, ok := m.lookup(p); ok {
		t.project, t.worktreePath, t.branch, wt, found = r, w.Path, w.Branch, w, true
		t.own = nested(p, w)
	}
	return t, wt, found, nil
}

// resolveBranch updates t.branch with the checked-out branch. It reads .git/HEAD
// directly (0 subprocesses) so titles reflect a recent `git switch` immediately; only
// when .git/HEAD cannot be parsed directly does it keep a fresh snapshot branch or fall
// back to `git symbolic-ref`.
func (m *Manager) resolveBranch(t *target, wt project.Worktree, hasWT bool) {
	if b, attached, ok := readHeadBranch(t.path); ok {
		if attached {
			t.branch = b
		} else {
			t.branch = ""
		}
		return
	}
	if hasWT && t.branch != "" && !wt.Status.RefreshedAt.IsZero() {
		return
	}
	ctx, cancel := context.WithTimeout(m.ctx, 5*time.Second)
	defer cancel()
	if b, ok := operation.NewRun(m.opts.Runner, t.path).Probe(ctx, m.opts.Git, "symbolic-ref", "--quiet", "--short", "HEAD"); ok && b != "" {
		t.branch = b
	}
}

func (m *Manager) lookup(path string) (project.Project, project.Worktree, bool) {
	if m.opts.Projects == nil {
		return project.Project{}, project.Worktree{}, false
	}
	return m.opts.Projects.Snapshot().Containing(path)
}

// nested reports whether path, which is inside w, is in a repository of its own there (a
// clone, a submodule) that is not registered. The project store knows nothing of it.
func nested(path string, w project.Worktree) bool {
	return path != w.Path && !repolock.Same(path, w.Path)
}

// slug returns the GitHub "owner/name" of t's repository, or "".
func (m *Manager) slug(t target) string {
	if t.own {
		return m.originSlug(t.path)
	}
	return t.project.GitHubSlug
}

// originSlug reads the GitHub "owner/name" from the origin of the repository dir is in.
func (m *Manager) originSlug(dir string) string {
	ctx, cancel := context.WithTimeout(m.ctx, 5*time.Second)
	defer cancel()
	url, _ := operation.NewRun(m.opts.Runner, dir).Probe(ctx, m.opts.Git, "remote", "get-url", "origin")
	return project.ParseGitHubSlug(url)
}

// nestedAt returns worktreePath, its symlinks resolved, when it is in a nested repository.
func (m *Manager) nestedAt(worktreePath string) (string, bool) {
	p, err := filepath.EvalSymlinks(worktreePath)
	if err != nil {
		return "", false
	}
	_, w, ok := m.lookup(p)
	return p, ok && nested(p, w)
}

// GitHubSlug implements Store.
func (m *Manager) GitHubSlug(projectID, worktreePath string) string {
	if dir, ok := m.nestedAt(worktreePath); ok {
		return m.originSlug(dir)
	}
	r, _ := m.ProjectFor(projectID, worktreePath)
	return r.GitHubSlug
}

// LocalOnly implements Store.
func (m *Manager) LocalOnly(projectID, worktreePath string) bool {
	if _, ok := m.nestedAt(worktreePath); ok {
		return false
	}
	r, ok := m.ProjectFor(projectID, worktreePath)
	return ok && IsLocalOnly(r)
}

// ProjectFor returns the registered project with the longest worktree containing
// worktreePath (symlinks resolved), else project projectID. A path inside a worktree, as
// the CLI sends for a command run from a subdirectory, resolves like the worktree itself.
// GitHubSlug, LocalOnly and the daemon's not-git rule all resolve a path through it, so a
// git or pull request command's reasons agree on which project a path is in. A repository
// nested in a worktree is in that project too, with a remote of its own (nested).
func (m *Manager) ProjectFor(projectID, worktreePath string) (project.Project, bool) {
	if m.opts.Projects == nil {
		return project.Project{}, false
	}
	if worktreePath != "" {
		p := worktreePath
		if rp, err := filepath.EvalSymlinks(worktreePath); err == nil {
			p = rp
		}
		if r, _, ok := m.lookup(p); ok {
			return r, true
		}
	}
	if projectID != "" {
		return m.opts.Projects.Snapshot().Project(projectID)
	}
	return project.Project{}, false
}

// body is an operation's work (operation.Request.Body).
type body func(ctx context.Context, x *Run) (summary, url string, err error)

// opError fails an operation with summary.
type opError struct{ summary string }

func (e *opError) Error() string { return e.summary }

// postOp is what follows an operation's work.
type postOp struct {
	// moves says what the operation may have changed here.
	moves moves
	// pushedTo is the GitHub "owner/name" to tell of a branch that was pushed, or "".
	pushedTo string
}

// moves is how much of a repository an operation may have changed, whether it worked or
// not: a push that was refused may have pushed, and a pull that failed has usually fetched,
// or stopped in the middle of a merge.
type moves int

const (
	movesNothing moves = iota // it opened a page in the browser
	// movesBranch: the checkout's branch, its upstream and the ref that says where it is on
	// the remote.
	movesBranch
	// movesRemoteRefs: any ref of a remote as well, and which one is the default branch.
	movesRemoteRefs
)

// afterPush is what follows an operation that pushes a branch to slug.
func afterPush(slug string) postOp { return postOp{moves: movesBranch, pushedTo: slug} }

// submit runs b on its checkout's lane and waits for it (operation.Executor.Submit).
func (m *Manager) submit(ctx context.Context, kind operation.Kind, title string, t target, post postOp, b body) (operation.Op, error) {
	x := &Run{m: m}
	return m.exec.Submit(ctx, operation.Request{
		Op:   operation.Op{Kind: kind, Title: title, WorktreePath: t.path, ProjectID: t.project.ID, Branch: t.branch},
		Lane: Checkout(t.path),
		Body: func(ctx context.Context, r *operation.Run) (string, string, error) {
			x.Run = r
			return b(ctx, x)
		},
		Settle:   func(ctx context.Context) { m.settle(ctx, title, t, post.moves) },
		Finished: func(op operation.Op) { m.tellGitHub(op, post.pushedTo, x.pushed) },
	})
}

// settle has the project store read what an operation changed and waits for that, for at
// most SettleTimeout: then the read goes on by itself. The store takes no turn in the
// repository (repolock) for it, so it cannot wait for the operation, or for another one.
func (m *Manager) settle(ctx context.Context, title string, t target, mv moves) {
	if mv == movesNothing || t.project.ID == "" || m.opts.Projects == nil {
		return
	}
	o := project.Operated{ProjectID: t.project.ID, Worktree: t.worktreePath, Nested: t.own, RemoteRefs: mv == movesRemoteRefs}
	read := make(chan struct{})
	m.bg.Go(func() {
		defer close(read)
		ctx, cancel := context.WithTimeout(m.ctx, RefreshTimeout)
		defer cancel()
		if err := m.opts.Projects.AfterOperation(ctx, o); err != nil && m.ctx.Err() == nil {
			m.log.Warn("gitops: reading what an operation changed", "project", o.ProjectID, "path", o.Worktree, "op", title, "err", err)
		}
	})
	select {
	case <-read:
	case <-m.after(SettleTimeout):
		m.log.Info("gitops: an operation finishes before what it changed is read", "project", o.ProjectID, "path", o.Worktree, "op", title, "waited", SettleTimeout)
	case <-ctx.Done():
	}
}

// tellGitHub tells the GitHub bridge in the background that final pushed its branch to
// slug. pushed (Run.pushed) holds whatever became of the operation afterwards.
func (m *Manager) tellGitHub(final operation.Op, slug string, pushed bool) {
	noopPush := final.Kind == operation.KindPush && final.OK() && !pushed
	if (pushed || final.OK() && !noopPush) && slug != "" && final.Branch != "" && m.opts.GitHub != nil {
		m.bg.Go(func() { m.notifyGitHub(slug, final.Branch) })
	}
}

// notifyGitHub tells the GitHub bridge that branch in slug changed.
func (m *Manager) notifyGitHub(slug, branch string) {
	ctx, cancel := context.WithTimeout(m.ctx, GitHubNotifyTimeout)
	defer cancel()
	m.opts.GitHub.NotifyBranchChanged(ctx, slug, branch)
}

// Run is one operation's execution, with what the Git operations add to it.
type Run struct {
	*operation.Run
	// GitHubSlug is the GitHub "owner/name" the checkout's origin names, or empty. Set for a
	// Job.
	GitHubSlug string

	m      *Manager
	pushed bool // Push worked, and changed origin or the branch's upstream
}

func (x *Run) git(ctx context.Context, args ...string) (operation.Result, error) {
	return x.Exec(ctx, operation.Cmd{Name: x.m.opts.Git, Args: args})
}

// gitHolding is git while no other command of the app's changes part of the repository
// (repolock); the checkout is this operation's own already, by its lane. Waiting is part of
// the operation: it counts towards its deadline.
func (x *Run) gitHolding(ctx context.Context, part repolock.Part, args ...string) (operation.Result, error) {
	return x.gitHoldingIf(ctx, part, func(context.Context) error { return nil }, args...)
}

// gitHoldingIf is gitHolding unless check, asked once it has its turn, returns an error.
func (x *Run) gitHoldingIf(ctx context.Context, part repolock.Part, check func(context.Context) error, args ...string) (res operation.Result, err error) {
	err = x.m.opts.Repos.Do(ctx, x.Dir, part, func(ctx context.Context) error {
		err := check(ctx)
		if err != nil {
			return err
		}
		res, err = x.git(ctx, args...)
		return err
	})
	if errors.Is(err, repolock.ErrNoTurn) {
		x.Note("# did not run: git %s", strings.Join(args, " "))
	}
	return res, err
}

// probe is Run.Probe with git.
func (x *Run) probe(ctx context.Context, args ...string) (string, bool) {
	return x.Probe(ctx, x.m.opts.Git, args...)
}

func dirExists(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.IsDir()
}
