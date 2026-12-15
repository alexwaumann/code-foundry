package gitops

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Defaults for Options.
const (
	DefaultWorkers = 4
	// KeepFinished is how many finished ops the snapshot keeps.
	KeepFinished = 20
	// MaxOutput caps Op.Output; the tail is kept.
	MaxOutput = 64 << 10
	// RefreshTimeout bounds the project refresh after an operation.
	RefreshTimeout = 30 * time.Second
	// GitHubNotifyTimeout bounds the post-op GitHub notification.
	GitHubNotifyTimeout = 5 * time.Second
)

// DefaultTimeouts bound each kind of operation, from start to finish.
var DefaultTimeouts = map[Kind]time.Duration{
	KindFetch:      3 * time.Minute,
	KindPull:       3 * time.Minute,
	KindPush:       3 * time.Minute,
	KindPRCreate:   3 * time.Minute,
	KindPROpen:     time.Minute,
	KindOpenEditor: 20 * time.Second,
	KindReveal:     10 * time.Second,
	KindOpenURL:    10 * time.Second,
}

// Options configures New.
type Options struct {
	// Bus receives Event. Required.
	Bus *bus.Bus
	// Projects maps paths to projects and is refreshed after ref-moving operations. May be nil
	// (no project ids, slugs or refreshes).
	Projects Projects
	// GitHub bridges gitops to the GitHub store for instant OpenPR cache lookups and
	// post-Push/post-CreatePR refresh notifications. Optional.
	GitHub GitHub
	Log    *slog.Logger
	// Runner runs processes. Default ExecRunner{}.
	Runner Runner
	// Workers bounds operations running at once across worktrees. Default DefaultWorkers.
	Workers int
	// Timeouts override DefaultTimeouts per kind.
	Timeouts map[Kind]time.Duration
	// Editor returns the editor command setting: shell-style words, optionally with
	// PathPlaceholder; "" means detect (see resolveEditor). Read on every open, so a
	// settings store can feed it live. Nil means "".
	Editor func() string
	// Git, Gh and Open are the executables. Defaults: "git" from PATH, gh from
	// LookPathGh, /usr/bin/open.
	Git, Gh, Open string
	// Now is the clock. Default time.Now.
	Now func() time.Time
	// Root bounds the files OpenEditor and Reveal accept: a symlink-resolved directory
	// (fsx.ResolveRoot). Default the home directory (fsx.HomeRoot).
	Root string

	editorEnv *editorEnv // tests
	appEnv    *appEnv    // tests
	iconEnv   *iconEnv   // tests
}

// Manager is the daemon's Store.
type Manager struct {
	opts  Options
	log   *slog.Logger
	lanes *lanes
	ctx   context.Context // cancelled by Close: kills running ops
	stop  context.CancelFunc
	seq   atomic.Uint64

	mu       sync.Mutex // guards closed, active, finished, snapshot publication
	closed   bool
	active   []*Op // queued and running, in queue order
	finished []Op  // newest first, at most KeepFinished
	snap     atomic.Pointer[Snapshot]
	bg       sync.WaitGroup // post-op refreshes
	apps     editorApps     // EditorApps' cache
	icons    appIcons       // AppIcons' cache
}

var _ Store = (*Manager)(nil)

// New returns a Manager. Close stops it.
func New(o Options) *Manager {
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Runner == nil {
		o.Runner = ExecRunner{}
	}
	if o.Workers <= 0 {
		o.Workers = DefaultWorkers
	}
	if o.Editor == nil {
		o.Editor = func() string { return "" }
	}
	if o.Git == "" {
		o.Git = "git"
	}
	if o.Open == "" {
		o.Open = "/usr/bin/open"
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Root == "" {
		if r, err := fsx.HomeRoot(); err == nil {
			o.Root = r
		} else {
			o.Log.Warn("no home directory: opening files is refused", "err", err)
		}
	}
	ctx, stop := context.WithCancel(context.Background())
	m := &Manager{opts: o, log: o.Log, lanes: newLanes(o.Workers), ctx: ctx, stop: stop}
	m.snap.Store(&Snapshot{})
	return m
}

// Close rejects new operations, kills running ones, and waits for every lane to drain.
func (m *Manager) Close() error {
	m.mu.Lock()
	m.closed = true
	m.mu.Unlock()
	m.stop()
	m.lanes.wait()
	m.bg.Wait()
	return nil
}

// Snapshot implements Store.
func (m *Manager) Snapshot() *Snapshot { return m.snap.Load() }

func (m *Manager) timeout(k Kind) time.Duration {
	if d, ok := m.opts.Timeouts[k]; ok && d > 0 {
		return d
	}
	return DefaultTimeouts[k]
}

// target is where an operation runs, resolved against the project snapshot.
type target struct {
	path         string // symlinks resolved (may be a subdirectory inside worktreePath)
	worktreePath string // matched registered worktree root from snapshot (empty if unregistered)
	project      project.Project
	branch       string // from the snapshot, or read from HEAD when resolved with needBranch
}

// resolve validates worktreePath (absolute, an existing directory) and finds the
// registered project containing it: an exact worktree match, else the longest containing
// worktree path. When needBranch is true, the checked-out branch is resolved from disk
// (reading .git/HEAD directly, falling back to git symbolic-ref only when needed);
// operations that do not use the branch (OpenEditor, Reveal) pass false and spawn no git
// subprocesses.
func (m *Manager) resolve(worktreePath string, needBranch bool) (target, error) {
	t, wt, found, err := m.resolvePath(worktreePath)
	if err != nil {
		return target{}, err
	}
	if needBranch {
		m.resolveBranch(&t, wt, found)
	}
	return t, nil
}

// resolvePath validates worktreePath and looks up its registered project/worktree from
// the in-memory project snapshot without executing any subprocesses.
func (m *Manager) resolvePath(worktreePath string) (target, project.Worktree, bool, error) {
	if worktreePath == "" {
		return target{}, project.Worktree{}, false, fmt.Errorf("%w: worktree path is required", ErrInvalidArgument)
	}
	if !filepath.IsAbs(worktreePath) {
		return target{}, project.Worktree{}, false, fmt.Errorf("%w: worktree path %q is not absolute", ErrInvalidArgument, worktreePath)
	}
	p, err := filepath.EvalSymlinks(filepath.Clean(worktreePath))
	if err != nil {
		return target{}, project.Worktree{}, false, fmt.Errorf("%w: worktree path: %v", ErrInvalidArgument, err)
	}
	if fi, err := os.Stat(p); err != nil || !fi.IsDir() {
		return target{}, project.Worktree{}, false, fmt.Errorf("%w: %s is not a directory", ErrInvalidArgument, worktreePath)
	}
	t := target{path: p}
	var wt project.Worktree
	var found bool
	if r, w, ok := m.lookup(p); ok {
		t.project, t.worktreePath, t.branch, wt, found = r, w.Path, w.Branch, w, true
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
	if b, ok := (&run{m: m, dir: t.path}).probe(ctx, "symbolic-ref", "--quiet", "--short", "HEAD"); ok && b != "" {
		t.branch = b
	}
}

func (m *Manager) lookup(path string) (project.Project, project.Worktree, bool) {
	if m.opts.Projects == nil {
		return project.Project{}, project.Worktree{}, false
	}
	var best project.Worktree
	var bestProject project.Project
	found := false
	for _, r := range m.opts.Projects.Snapshot().Projects {
		for _, w := range r.Worktrees {
			if w.Path == path {
				return r, w, true
			}
			if strings.HasPrefix(path, w.Path+string(filepath.Separator)) && len(w.Path) > len(best.Path) {
				best, bestProject, found = w, r, true
			}
		}
	}
	return bestProject, best, found
}

// GitHubSlug implements Store.
func (m *Manager) GitHubSlug(projectID, worktreePath string) string {
	r, _ := m.ProjectFor(projectID, worktreePath)
	return r.GitHubSlug
}

// LocalOnly implements Store.
func (m *Manager) LocalOnly(projectID, worktreePath string) bool {
	r, ok := m.ProjectFor(projectID, worktreePath)
	return ok && IsLocalOnly(r)
}

// ProjectFor returns the registered project with the longest worktree containing
// worktreePath (symlinks resolved), else project projectID. A path inside a worktree, as
// the CLI sends for a command run from a subdirectory, resolves like the worktree itself.
// GitHubSlug, LocalOnly and the daemon's not-git rule all resolve a path through it, so a
// git or pull request command's reasons agree on which project a path is in.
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

// body is an operation's work. It returns the summary and URL on success; on error,
// the op fails with the error's message as summary (see opError).
type body func(ctx context.Context, x *run) (summary, url string, err error)

// opError fails an operation with a summary picked from the command output.
type opError struct{ summary string }

func (e *opError) Error() string { return e.summary }

// refreshMode says how much of the project store to refresh after an operation finishes.
type refreshMode int

const (
	_ refreshMode = iota // zero value: no project refresh
	// refreshProject reconciles the whole project (Fetch, Pull, or pushing the default branch).
	refreshProject
	// refreshPush refreshes only the single worktree via TouchNow when pushing a known
	// non-default branch, and reconciles the whole project otherwise.
	refreshPush
)

// postOp configures background refreshes triggered after an operation finishes.
type postOp struct {
	refresh       refreshMode
	notifyGH      bool
	githubSlug    string
	defaultBranch string
	worktreePath  string
}

// worktreeToucher is implemented by project.Store (TouchNow) so a feature-branch push
// refreshes only that worktree instead of reconciling every worktree in the project.
type worktreeToucher interface {
	TouchNow(path string)
}

// lane is the queue an operation of kind k started in path runs on. Git operations share
// their checkout's. Launching an app touches no checkout, so a launch only takes turns
// with launches from the same directory: on the checkout's lane, Finder and the editor
// would wait for every Git operation in it.
func lane(k Kind, path string) string {
	if k.Launch() {
		return "launch:" + path // no checkout: those are absolute paths
	}
	return Checkout(path)
}

// submit runs b on its lane and waits for it. The operation runs on the store's
// context, not ctx: once queued it completes even if the caller goes away (a push
// should not be half-cancelled because a CLI was interrupted). ctx only bounds the wait.
func (m *Manager) submit(ctx context.Context, kind Kind, title string, t target, post postOp, b body) (Op, error) {
	op := &Op{
		ID:           "op-" + strconv.FormatUint(m.seq.Add(1), 10),
		Kind:         kind,
		State:        StateQueued,
		Title:        title,
		WorktreePath: t.path,
		ProjectID:    t.project.ID,
		Branch:       t.branch,
		QueuedAt:     m.opts.Now(),
	}
	done := make(chan Op, 1)
	key := lane(kind, t.path) // reads the disk: before taking mu
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Op{}, ErrClosed
	}
	m.active = append(m.active, op)
	waits := m.lanes.submit(key, func() { done <- m.execute(op, post, b) })
	if waits {
		m.publishLocked(Queued, *op)
	}
	m.mu.Unlock()

	select {
	case res := <-done:
		return res, nil
	case <-ctx.Done():
		return Op{}, ctx.Err()
	}
}

func (m *Manager) execute(op *Op, post postOp, b body) Op {
	m.mu.Lock()
	op.State = StateRunning
	op.StartedAt = m.opts.Now()
	m.publishLocked(Started, *op)
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(m.ctx, m.timeout(op.Kind))
	defer cancel()
	x := &run{m: m, dir: op.WorktreePath}
	summary, url, err := b(ctx, x)
	if err != nil {
		switch {
		case ctx.Err() == context.DeadlineExceeded:
			summary = fmt.Sprintf("timed out after %s", m.timeout(op.Kind))
		case m.ctx.Err() != nil:
			summary = "canceled: daemon is shutting down"
		default:
			summary = err.Error()
		}
	}

	m.mu.Lock()
	op.FinishedAt = m.opts.Now()
	op.Duration = op.FinishedAt.Sub(op.StartedAt)
	if x.resolvedBranch != "" {
		op.Branch = x.resolvedBranch
	}
	op.Summary, op.URL, op.Output = summary, url, x.output()
	op.State = StateSucceeded
	if err != nil {
		op.State = StateFailed
	}
	final := *op
	m.active = slices.DeleteFunc(m.active, func(o *Op) bool { return o == op })
	m.finished = append([]Op{final}, m.finished...)
	if len(m.finished) > KeepFinished {
		m.finished = m.finished[:KeepFinished]
	}
	m.publishLocked(Finished, final)
	m.afterOpLocked(final, post, x.setUpstream)
	m.mu.Unlock()
	m.log.Info("gitops", "op", final.ID, "kind", final.Kind.String(), "path", final.WorktreePath,
		"ok", final.OK(), "summary", final.Summary, "duration", final.Duration)
	return final
}

// afterOpLocked schedules background project and GitHub refreshes after final finishes.
// Called with m.mu held.
func (m *Manager) afterOpLocked(final Op, post postOp, setUpstream bool) {
	noopPush := final.Kind == KindPush && final.OK() && final.Summary == "already up to date" && !setUpstream
	if final.ProjectID != "" && m.opts.Projects != nil {
		switch post.refresh {
		case refreshProject:
			m.bg.Go(func() { m.refresh(final.ProjectID) })
		case refreshPush:
			// A no-op push ("already up to date") that did not set a new upstream
			// changes no local config or remote refs.
			if noopPush {
				break
			}
			// Pushing a non-default feature branch only updates that worktree's upstream
			// and ahead/behind counts; use TouchNow on the registered worktree root when
			// available instead of scanning every worktree in the project.
			if post.defaultBranch != "" && final.Branch != "" && final.Branch != post.defaultBranch && post.worktreePath != "" {
				if wt, ok := m.opts.Projects.(worktreeToucher); ok {
					path := post.worktreePath
					m.bg.Go(func() { wt.TouchNow(path) })
					break
				}
			}
			m.bg.Go(func() { m.refresh(final.ProjectID) })
		}
	}
	if post.notifyGH && final.OK() && !noopPush && post.githubSlug != "" && final.Branch != "" && m.opts.GitHub != nil {
		slug, branch := post.githubSlug, final.Branch
		m.bg.Go(func() { m.notifyGitHub(slug, branch) })
	}
}

// refresh asks the project store to re-read the project after its refs moved.
func (m *Manager) refresh(projectID string) {
	ctx, cancel := context.WithTimeout(m.ctx, RefreshTimeout)
	defer cancel()
	if err := m.opts.Projects.Refresh(ctx, projectID); err != nil && m.ctx.Err() == nil {
		m.log.Warn("gitops: project refresh", "project", projectID, "err", err)
	}
}

// notifyGitHub tells the GitHub bridge that branch in slug changed (Push or CreatePR).
func (m *Manager) notifyGitHub(slug, branch string) {
	ctx, cancel := context.WithTimeout(m.ctx, GitHubNotifyTimeout)
	defer cancel()
	m.opts.GitHub.NotifyBranchChanged(ctx, slug, branch)
}

// publishLocked rebuilds the snapshot and publishes ev. Holding mu keeps events in
// order and each one consistent with the snapshot at publish time.
func (m *Manager) publishLocked(t EventType, op Op) {
	s := &Snapshot{Ops: make([]Op, 0, len(m.active)+len(m.finished))}
	for _, o := range m.active {
		s.Ops = append(s.Ops, *o)
	}
	s.Ops = append(s.Ops, m.finished...)
	m.snap.Store(s)
	bus.Publish(m.opts.Bus, Event{Type: t, Op: op})
}

// run is one operation's execution: it runs commands in the worktree and keeps the
// transcript.
type run struct {
	m              *Manager
	dir            string
	resolvedBranch string
	setUpstream    bool
	out            strings.Builder
}

// exec runs c, appends "$ <cmd>" and its output to the transcript, and returns the
// result. A non-zero exit becomes an *opError with a summary from the output.
func (x *run) exec(ctx context.Context, c Cmd) (Result, error) {
	if c.Dir == "" {
		c.Dir = x.dir
	}
	fmt.Fprintf(&x.out, "$ %s\n", c)
	res := x.m.opts.Runner.Run(ctx, c)
	// Progress lines ("Rebasing (1/1)\r") would render as one run-on line in the GUI.
	out := strings.ReplaceAll(strings.ReplaceAll(res.Combined, "\r\n", "\n"), "\r", "\n")
	x.out.WriteString(out)
	if out != "" && !strings.HasSuffix(out, "\n") {
		x.out.WriteByte('\n')
	}
	if res.Err != nil {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		if res.ExitCode < 0 {
			fmt.Fprintf(&x.out, "%v\n", res.Err)
			return res, &opError{summary: fmt.Sprintf("%s: %v", displayName(c.Name), res.Err)}
		}
		fmt.Fprintf(&x.out, "(exit %d)\n", res.ExitCode)
		return res, &opError{summary: failureSummary(res.Combined)}
	}
	return res, nil
}

func (x *run) git(ctx context.Context, args ...string) (Result, error) {
	return x.exec(ctx, Cmd{Name: x.m.opts.Git, Args: args})
}

// probe runs a read-only git query that is not part of the transcript (its failure is
// an answer, not an error) and returns trimmed stdout and whether it exited 0.
func (x *run) probe(ctx context.Context, args ...string) (string, bool) {
	res := x.m.opts.Runner.Run(ctx, Cmd{Dir: x.dir, Name: x.m.opts.Git, Args: args})
	return strings.TrimSpace(res.Stdout), res.Err == nil
}

func dirExists(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.IsDir()
}

// note appends a line to the transcript.
func (x *run) note(format string, a ...any) {
	fmt.Fprintf(&x.out, format+"\n", a...)
}

func (x *run) output() string {
	s := x.out.String()
	if len(s) > MaxOutput {
		s = "…(truncated)\n" + strings.ToValidUTF8(s[len(s)-MaxOutput:], "")
	}
	return s
}
