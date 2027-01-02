package project

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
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
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// Defaults for Options.
const (
	DefaultWorkers       = 4
	DefaultDebounce      = 300 * time.Millisecond
	DefaultFetchInterval = 2 * time.Minute
	// DefaultTreeDebounce is the file-tree coalescing window for idle worktrees: a dev
	// server or build writing continuously costs at most one `git status` per second per
	// idle worktree. Active worktrees default to DefaultActiveTreeDebounce.
	DefaultTreeDebounce = time.Second
	// DefaultActiveTreeDebounce is the tree coalescing window for an active worktree
	// (one with a live thread or watched detail) when Options.TreeDebounce is not set
	// (at most ~3.3 `git status` runs/s under continuous writes).
	DefaultActiveTreeDebounce = 300 * time.Millisecond
	// DefaultPollInterval is a backstop: the FSEvents stream and thread Touch/TouchNow
	// see live edits, so the live backstop poll runs every 5 min (and IdlePollInterval
	// aligns with IdleFetchInterval at 15 min).
	DefaultPollInterval = 5 * time.Minute
	// fetchTimeout bounds one `git fetch`; WorktreeTimeout bounds worktree add/remove,
	// which may check out or delete a large tree.
	fetchTimeout    = 2 * time.Minute
	WorktreeTimeout = 5 * time.Minute
	// StartFetchTimeout bounds CreateWorktree's fetch of its start point, and DeleteBranch's of
	// origin's branch: the user is waiting, and a stale start point is better than a long hang.
	StartFetchTimeout = 20 * time.Second
)

// Options configures Start.
type Options struct {
	DB  *sql.DB  // required; holds the projects table
	Bus *bus.Bus // required; receives Event values
	// WorktreeRoot is where CreateWorktree puts every worktree:
	// <WorktreeRoot>/<owner>/<repo>/<branch>. Required, absolute. Being inside it does not
	// make a worktree Managed; CreateWorktree recording it does (made.go).
	WorktreeRoot string
	// AllowedRoot is the directory every registered project must resolve inside
	// (symlinks followed). Empty means the user's home directory; tests set a temp dir.
	AllowedRoot string
	Log         *slog.Logger
	// Runner runs git. Defaults to ExecRunner{}.
	Runner Runner
	// Repos makes the git commands that change what linked worktrees share take turns
	// with gitops' and the others'. Defaults to Locks of the store's own.
	Repos *repolock.Locks
	// Workers bounds concurrent git refresh jobs. Defaults to DefaultWorkers.
	Workers int
	// Debounce is the per-job coalescing window for fs events in git's directories
	// (HEAD, index, logs, refs, admin dirs), rescans, and a known directory going
	// away. Zero means DefaultDebounce.
	Debounce time.Duration
	// TreeDebounce is the per-worktree coalescing window for fs events in a
	// worktree's tree (its files, at any depth). Zero means DefaultTreeDebounce.
	TreeDebounce time.Duration
	// ActiveTreeDebounce is the tree coalescing window for active worktrees (those with a
	// live thread or watched detail). Zero means DefaultActiveTreeDebounce when
	// TreeDebounce is zero, or TreeDebounce when TreeDebounce is explicitly set.
	ActiveTreeDebounce time.Duration
	// FetchInterval is how often each live project runs `git fetch --prune`
	// (activity.go). Zero means DefaultFetchInterval; negative disables fetching.
	FetchInterval time.Duration
	// IdleFetchInterval is how often each idle project is fetched. Zero means
	// DefaultIdleFetchInterval; it is never shorter than FetchInterval.
	IdleFetchInterval time.Duration
	// PollInterval is the backstop poll of a live project (a reconcile) and of an
	// active worktree (a status refresh once its status is this old), for changes the
	// FSEvents stream cannot see (a ref moved in a packed or reftable store, a stream
	// that failed to start, a network volume). Zero means DefaultPollInterval; negative
	// disables polling.
	PollInterval time.Duration
	// IdlePollInterval is the backstop poll of an idle project and of a worktree that
	// is not active, even in a live project. Zero means DefaultIdlePollInterval; it is
	// never shorter than PollInterval.
	IdlePollInterval time.Duration
	// TouchDebounce is Touch's per-worktree coalescing window. Zero means
	// DefaultTouchDebounce.
	TouchDebounce time.Duration
	// Now returns the current time. Defaults to time.Now.
	Now func() time.Time

	// QuietStream is for a test of what comes before the file watcher tells of a change: the
	// stream starts over its paths and tells of nothing.
	QuietStream bool
	// streams starts the fs event stream; nil means fseventsSource. Tests set their
	// own (fakestream_test.go).
	streams streamSource
	// wake overrides the sleep/wake monitor in tests (sleepwake.go).
	wake *wakeConfig
	// loopTimers replaces the tier loops' timers in tests (activity.go).
	loopTimers func(name string, d time.Duration) tierTimer
}

// projectMeta is a project's metadata slot, written only by Register, the project's
// reconcile job, and Rename (the name alone; rename.go).
type projectMeta struct {
	ID            string
	Path          string
	Name          string
	RegisteredAt  time.Time
	DefaultBranch string
	GitHubSlug    string
	OriginURL     string
	Remotes       []string // sorted; replaced, never mutated in place
	// Git: the project has .git (nogit.go). Seeded from disk on load and register,
	// then kept by reconcile.
	Git   bool
	Error string
	// FolderGone: Error is errFolderGone (Project.FolderGone).
	FolderGone bool
	// IncludeIgnored are the project's include patterns (include.go); replaced, never
	// mutated in place.
	IncludeIgnored []string
}

// equal reports whether m and o hold the same metadata. Update it with the fields.
func (m *projectMeta) equal(o *projectMeta) bool {
	return m.ID == o.ID && m.Path == o.Path && m.Name == o.Name && m.RegisteredAt.Equal(o.RegisteredAt) &&
		m.DefaultBranch == o.DefaultBranch && m.GitHubSlug == o.GitHubSlug && m.OriginURL == o.OriginURL &&
		slices.Equal(m.Remotes, o.Remotes) && m.Git == o.Git && m.Error == o.Error && m.FolderGone == o.FolderGone &&
		slices.Equal(m.IncludeIgnored, o.IncludeIgnored)
}

func (m *projectMeta) commonDir() string { return filepath.Join(m.Path, ".git") }

type projectState struct {
	meta atomic.Pointer[projectMeta]
	// base is origin/<default> resolved to a sha; written only by the project's jobBase.
	base atomic.Pointer[projectBase]
	// lazy is the last base move left to jobBaseCounts, with the worktrees that got a
	// status for it instead; written only by jobBase (basecounts.go).
	lazy atomic.Pointer[lazyBase]
	// wts is guarded by Git.mu; reconcile and CreateWorktree add slots, reconcile removes them.
	wts map[string]*wtSlot
	// hydrated is true when Start loaded cached state from SQLite; cleared on the first
	// live reconcile so subscribers always observe a post-reconcile ProjectUpdated.
	// Guarded by Git.mu.
	hydrated bool
	// cached is Project.Cached: set with hydrated, cleared by the first successful
	// reconcile (a failed one leaves it). Guarded by Git.mu.
	cached bool
}

// statusDiskStamp snapshots .git/index right before `git status` runs so CompareWorktree
// can tell whether Status.Conflicted is still current without spawning `git ls-files --unmerged`.
type statusDiskStamp struct {
	index fileStamp
}

// wtSlot is one worktree's snapshot slot, written only by its status job (and seeded
// by the reconcile job that creates it), except cur's base fields and base, which
// jobBaseCounts also writes while it holds mu (basecounts.go).
type wtSlot struct {
	// mu is held by the status job for its whole run, and tried by jobBaseCounts to
	// store a base comparison: so cur and base have one writer at a time.
	mu  sync.Mutex
	cur atomic.Pointer[Worktree]
	// base memoizes the last base ahead/behind by (HEAD, base sha); written by the
	// status job, and by jobBaseCounts under mu.
	base atomic.Pointer[baseCount]
	// entries is the changed paths from the last successful status (nil when none),
	// from which the detail job derives the uncommitted files (uncommittedFiles);
	// written only by the status job, which keeps the last list when a refresh fails.
	// It is kept off Status, which is compared with ==.
	entries atomic.Pointer[[]statusEntry]
	// seen is what the last successful `git status` said, for CheckoutRevision; written only
	// by the status job.
	seen atomic.Pointer[statusSeen]
	// statusStamp records the index and root stamps captured right before the last
	// successful `git status`; written only by the status job.
	statusStamp atomic.Pointer[statusDiskStamp]
	// heard is the store's heard count when the file watcher last told of a change in the
	// worktree's files, or of one it may have missed, or when the slot was made (TreeMark).
	heard atomic.Uint64
	admin string // linked worktree admin dir; guarded by Git.mu
	// gitDir is the worktree's git admin dir (worktreeAdminDir), where the status job
	// reads operation markers (operation.go). Resolved by reconcile; guarded by Git.mu.
	gitDir string
}

// Git is the daemon's project store, backed by the git CLI.
type Git struct {
	db     *sql.DB
	bus    *bus.Bus
	log    *slog.Logger
	runner Runner
	repos  *repolock.Locks // repo.go
	now    func() time.Time
	wtRoot string
	// wtRootReal is wtRoot with symlinks resolved as far as it exists: a stream path.
	wtRootReal string
	// root is Options.AllowedRoot with symlinks resolved.
	root string

	snap atomic.Pointer[Snapshot]

	// heard counts what moves a wtSlot's heard: every slot's is another number (TreeMark).
	heard atomic.Uint64
	// userFiles is the user's part of gitFiles, from the environment, once.
	userFilesOnce sync.Once
	userFiles     []string

	mu       sync.RWMutex
	projects map[string]*projectState
	// routes is the fs event routing table (watch.go): every known directory of every
	// project -> owner. Each project's entries are written by reconcile and
	// CreateWorktree (and dropped by Unregister).
	routes map[string]watchTarget
	// made is the worktrees the app made, by path (made.go); guarded by mu.
	made map[string]madeWorktree
	// moved is where each located project lives now, by id, removed ones too (moved.go); guarded by mu.
	moved map[string]string
	// follower follows a stored move (moved_follow.go); guarded by followMu, which a move holds
	// while its followers run.
	followMu sync.Mutex
	follower Follower

	// pubMu serializes snapshot rebuild + store + publish so events are ordered and
	// each one reflects the snapshot current when it was published.
	pubMu sync.Mutex
	// renameMu serializes Rename's check of the other projects' names and its write, and the
	// other writes of a project's registration: a locate, an include change, a restore and the
	// removal.
	renameMu sync.Mutex

	// removing, when set, is told of a worktree right before it is removed (SetRemoving).
	removing atomic.Pointer[func(path string)]

	fs               *fsWatcher
	sched            *scheduler
	deb              *debouncer    // git's directories, rescans, a known directory going away
	treeDeb          *debouncer    // edits in a worktree's tree
	activeTreeWindow time.Duration // snappier tree debounce window for active worktrees
	// fresh tells GitStatus's readers once a worktree was made FreshFor ago: its cleanup
	// verdict is then another one, though nothing in it changed.
	fresh *debouncer
	// touch debounces Touch, apart from deb and treeDeb so fs events keep their
	// shorter windows.
	touch *debouncer

	// live is the worktrees with a live thread (SetLiveWorktrees); pollNudge and
	// fetchNudge wake the tier loops when a project may have turned live (activity.go).
	// fetchWake wakes the fetch loop immediately on system wake (sleepwake.go).
	live       liveSet
	followed   followers // the worktrees that pages show (followed.go)
	looks      looks     // when each worktree was last looked at (look.go)
	pollNudge  chan struct{}
	fetchNudge chan struct{}
	fetchWake  chan struct{}
	// net is whether the Mac is offline, and whether a fetch round waited for it
	// (offline.go).
	net struct {
		sync.Mutex
		offline, missed bool
	}
	// fetchLoop says that fetching is on; asked are the fetches wanted before their time
	// (fetch_asked.go).
	fetchLoop  bool
	asked      askedFetches
	wakeCfg    *wakeConfig
	loopTimers func(name string, d time.Duration) tierTimer

	details detailState   // worktree detail cache (detail.go)
	files   fileCollector // live worktrees' file changes (files.go)
	// autoPull is the daemon's auto pull hooks and the passes running (autopull.go).
	autoPull autoPullState
	// fetches runs the fetch loop's fetches (fetchpool.go).
	fetches fetchPool
	// lastFetch spares a fetch of one branch that another just made (repo.go).
	lastFetch lastFetches
	// catFiles pools persistent `git cat-file --batch-command` workers when running with
	// ExecRunner (nil when a custom test Runner is injected).
	catFiles *catFilePool
	// directMeta reads .git/config and refs directly in Go when running with ExecRunner
	// (nil when a custom test Runner is injected).
	directMeta *directGitMeta
	// snapCache persists cold-start project snapshots to SQLite asynchronously.
	snapCache *snapshotCache
	// compareCache holds bounded LRUs for immutable compare queries and openCompare reuse.
	compareCache *compareCaches
	// refsCache caches ListRefs per project until invalidated by mutations or FSEvents.
	refsCache refsCache
	// refSums memoizes refsSum per project (checkout_revision.go).
	refSums refSums
	// aheadBehindUnsupported is set once git rejects for-each-ref's %(ahead-behind:)
	// (before 2.41): jobBaseCounts then uses rev-list per worktree (basecounts.go).
	aheadBehindUnsupported atomic.Bool

	cancel context.CancelFunc
	wg     sync.WaitGroup
}

var (
	_ Registry     = (*Git)(nil)
	_ GitReader    = (*Git)(nil)
	_ GitChanges   = (*Git)(nil)
	_ CleanupStore = (*Git)(nil)
)

// Start loads registered projects, starts the watcher, workers, and periodic loops, and
// schedules an initial reconcile of every project. It returns without waiting for git.
func Start(ctx context.Context, opts Options) (*Git, error) {
	if opts.DB == nil || opts.Bus == nil {
		return nil, errors.New("project: Options.DB and Options.Bus are required")
	}
	if !filepath.IsAbs(opts.WorktreeRoot) {
		return nil, fmt.Errorf("project: Options.WorktreeRoot must be an absolute path, got %q", opts.WorktreeRoot)
	}
	root, err := allowedRoot(opts.AllowedRoot)
	if err != nil {
		return nil, err
	}
	g := &Git{
		root:       root,
		db:         opts.DB,
		bus:        opts.Bus,
		wtRoot:     opts.WorktreeRoot,
		wtRootReal: resolveMissing(opts.WorktreeRoot),
		log:        cmp.Or(opts.Log, slog.Default()).With("store", "project"),
		runner:     opts.Runner,
		repos:      opts.Repos,
		now:        opts.Now,
		projects:   map[string]*projectState{},
		routes:     map[string]watchTarget{},
		// Buffered: a nudge while a round runs is kept for the next one.
		pollNudge:  make(chan struct{}, 1),
		fetchNudge: make(chan struct{}, 1),
		fetchWake:  make(chan struct{}, 1),
		wakeCfg:    opts.wake,
		loopTimers: opts.loopTimers,
	}
	if g.runner == nil {
		g.runner = NewExecRunner()
	}
	if g.repos == nil {
		g.repos = repolock.New()
	}
	if g.now == nil {
		g.now = time.Now
	}
	g.compareCache = newCompareCaches()
	if er, ok := execRunnerOf(g.runner); ok {
		g.catFiles = newCatFilePool(er, g.now)
		g.directMeta = &directGitMeta{runner: er, env: er.env}
	}
	metas, err := g.load(ctx)
	if err != nil {
		return nil, err
	}
	for _, m := range metas {
		st := &projectState{wts: map[string]*wtSlot{}}
		st.meta.Store(m)
		g.projects[m.ID] = st
	}
	if g.made, err = g.loadMade(ctx); err != nil {
		return nil, err
	}
	if g.moved, err = g.loadMoved(ctx); err != nil {
		return nil, err
	}
	g.hydrateSnapshots(ctx)
	g.snapCache = newSnapshotCache(g.db, g.log, g.now, defaultCacheFlushDelay, g.buildCachedProject)

	ctx, g.cancel = context.WithCancel(context.WithoutCancel(ctx))
	g.sched = newScheduler(ctx, cmp.Or(opts.Workers, DefaultWorkers), g.runJob)
	g.deb = newDebouncer(cmp.Or(opts.Debounce, DefaultDebounce), func(k jobKey) { g.sched.requestPrio(k, g.eventPrio(k)) })
	g.fresh = newDebouncer(FreshFor, func(k jobKey) {
		bus.Publish(g.bus, GitStatusChanged{ProjectID: k.projectID, Path: k.path})
	})
	g.staysFresh()
	treeWindow := cmp.Or(opts.TreeDebounce, DefaultTreeDebounce)
	g.treeDeb = newDebouncer(treeWindow, func(k jobKey) { g.sched.requestPrio(k, g.eventPrio(k)) })
	switch {
	case opts.ActiveTreeDebounce > 0:
		g.activeTreeWindow = opts.ActiveTreeDebounce
	case opts.TreeDebounce == 0:
		g.activeTreeWindow = DefaultActiveTreeDebounce
	default:
		g.activeTreeWindow = treeWindow
	}
	g.touch = newDebouncer(cmp.Or(opts.TouchDebounce, DefaultTouchDebounce), func(k jobKey) {
		g.log.Debug("worktree touched", "path", k.path, "debounced", true)
		g.sched.requestPrio(k, g.eventPrio(k))
	})
	if opts.QuietStream {
		opts.streams = quietSource
	}
	g.fs = newFSWatcher(g.log, opts.streams, g.streamPaths, g.onEvents)
	g.wg.Go(func() { g.fs.run(ctx) })
	g.wg.Go(g.fs.dispatch)
	if t := tiers(opts.FetchInterval, opts.IdleFetchInterval, DefaultFetchInterval, DefaultIdleFetchInterval); t.live > 0 {
		// Every project is due in the first round (zero seed), shortly after start.
		s := newTierSched(t, time.Time{})
		s.sooner, g.fetchLoop = g.asked.pace, true
		g.wg.Go(func() {
			g.tierLoop(ctx, "fetch", s, min(t.live, firstFetchDelay), g.fetchNudge, g.fetchWake, g.fetchWaits, g.fetchAsync, nil)
		})
	}
	if t := tiers(opts.PollInterval, opts.IdlePollInterval, DefaultPollInterval, DefaultIdlePollInterval); t.live > 0 {
		// The initial reconcile below refreshes everything, so each project's first
		// reconcile, and each worktree's first status, is one interval after start.
		s, ws := newTierSched(t, g.now()), newWtPollSched(t, g.now())
		g.wg.Go(func() {
			g.tierLoop(ctx, "poll", s, t.live, g.pollNudge, nil, nil, g.poll, func(now time.Time) time.Duration {
				return g.pollWorktrees(ws, now)
			})
		})
	}
	g.wg.Go(func() { g.runWakeMonitor(ctx) })

	g.commit(nil)
	for _, m := range metas {
		g.sched.request(jobKey{kind: jobReconcile, projectID: m.ID})
	}
	return g, nil
}

// allowedRoot resolves Options.AllowedRoot, defaulting to the user's home directory.
func allowedRoot(root string) (string, error) {
	if root == "" {
		r, err := fsx.HomeRoot()
		if err != nil {
			return "", fmt.Errorf("project: allowed root: %w", err)
		}
		return r, nil
	}
	r, err := fsx.ResolveRoot(root)
	if err != nil {
		return "", fmt.Errorf("project: Options.AllowedRoot: %w", err)
	}
	return r, nil
}

func interval(v, def time.Duration) time.Duration {
	if v == 0 {
		return def
	}
	return v
}

// Close stops all goroutines and the FSEvents stream. In-flight git commands are
// cancelled.
func (g *Git) Close() error {
	g.cancel()
	g.deb.close()
	g.treeDeb.close()
	g.touch.close()
	g.fresh.close()
	g.sched.close()
	g.wg.Wait()
	if g.snapCache != nil {
		g.snapCache.close()
	}
	if g.catFiles != nil {
		g.catFiles.close()
	}
	g.compareCache.clear()
	return nil
}

// Snapshot implements Registry.
func (g *Git) Snapshot() *Snapshot { return g.snap.Load() }

func (g *Git) load(ctx context.Context) ([]*projectMeta, error) {
	rows, err := g.db.QueryContext(ctx, `SELECT id, path, name, registered_at FROM projects`)
	if err != nil {
		return nil, fmt.Errorf("project: load: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []*projectMeta
	for rows.Next() {
		var (
			m  projectMeta
			ms int64
		)
		if err := rows.Scan(&m.ID, &m.Path, &m.Name, &ms); err != nil {
			return nil, fmt.Errorf("project: load: %w", err)
		}
		m.RegisteredAt = time.UnixMilli(ms)
		// Known before the first reconcile, so a git project never shows as one
		// without git while the daemon starts.
		m.Git = hasDotGit(m.Path)
		out = append(out, &m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("project: load: %w", err)
	}
	includes, err := g.loadIncludes(ctx)
	if err != nil {
		return nil, err
	}
	for _, m := range out {
		m.IncludeIgnored = includes[m.ID]
	}
	return out, nil
}

// --- snapshot and events ---------------------------------------------------------

// commit rebuilds the snapshot from every slot, stores it, and publishes as one change the
// events produced by events(snapshot) (events may be nil) and also.
func (g *Git) commit(events func(*Snapshot) []Event, also ...bus.Event) {
	g.pubMu.Lock()
	defer g.pubMu.Unlock()
	g.mu.RLock()
	snap := g.buildLocked()
	g.mu.RUnlock()
	var all []bus.Event
	if events != nil {
		all = bus.Each(events(snap))
	}
	bus.Commit(g.bus, func() { g.snap.Store(snap) }, append(all, also...)...)
}

func (g *Git) buildLocked() *Snapshot {
	snap := &Snapshot{Projects: make([]Project, 0, len(g.projects))}
	for _, st := range g.projects {
		m := st.meta.Load()
		r := Project{
			ID: m.ID, Path: m.Path, Name: m.Name, RegisteredAt: m.RegisteredAt,
			DefaultBranch: m.DefaultBranch, GitHubSlug: m.GitHubSlug, OriginPath: originPath(m.OriginURL),
			Remotes: m.Remotes, Git: m.Git, Error: m.Error, FolderGone: m.FolderGone, IncludeIgnored: m.IncludeIgnored,
			Cached: st.cached, Worktrees: make([]Worktree, 0, len(st.wts)),
		}
		for _, slot := range st.wts {
			w := *slot.cur.Load()
			g.managedLocked(&w)
			r.Worktrees = append(r.Worktrees, w)
		}
		slices.SortFunc(r.Worktrees, func(a, b Worktree) int {
			if a.IsMain != b.IsMain {
				if a.IsMain {
					return -1
				}
				return 1
			}
			return cmp.Compare(a.Path, b.Path)
		})
		snap.Projects = append(snap.Projects, r)
	}
	slices.SortFunc(snap.Projects, func(a, b Project) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.Path, b.Path))
	})
	return snap
}

func projectUpdated(id string) func(*Snapshot) []Event {
	return func(s *Snapshot) []Event {
		if r, ok := s.Project(id); ok {
			return []Event{ProjectUpdated{Project: r}}
		}
		return nil
	}
}

// --- lookups ---------------------------------------------------------------------

func (g *Git) project(id string) *projectState {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.projects[id]
}

func (g *Git) slot(projectID, path string) *wtSlot {
	g.mu.RLock()
	defer g.mu.RUnlock()
	if st := g.projects[projectID]; st != nil {
		return st.wts[path]
	}
	return nil
}

func (g *Git) statusKeys(projectID string) []jobKey {
	g.mu.RLock()
	defer g.mu.RUnlock()
	st := g.projects[projectID]
	if st == nil {
		return nil
	}
	keys := make([]jobKey, 0, len(st.wts))
	for p := range st.wts {
		keys = append(keys, jobKey{kind: jobStatus, projectID: projectID, path: p})
	}
	return keys
}

// uninitializedStatusKeys returns status job keys for worktrees in projectID that have
// never completed a status refresh yet (RefreshedAt is zero).
func (g *Git) uninitializedStatusKeys(projectID string) []jobKey {
	g.mu.RLock()
	defer g.mu.RUnlock()
	st := g.projects[projectID]
	if st == nil {
		return nil
	}
	var keys []jobKey
	for p, slot := range st.wts {
		if slot.cur.Load().Status.RefreshedAt.IsZero() {
			keys = append(keys, jobKey{kind: jobStatus, projectID: projectID, path: p})
		}
	}
	return keys
}

// defaultBranchStatusKeys returns status job keys for non-detached worktrees in
// projectID checked out on its default branch (the only candidates for auto pull).
func (g *Git) defaultBranchStatusKeys(projectID string) []jobKey {
	g.mu.RLock()
	defer g.mu.RUnlock()
	st := g.projects[projectID]
	if st == nil {
		return nil
	}
	def := st.meta.Load().DefaultBranch
	if def == "" {
		return nil
	}
	var keys []jobKey
	for p, slot := range st.wts {
		w := slot.cur.Load()
		if !w.Detached && w.Branch == def {
			keys = append(keys, jobKey{kind: jobStatus, projectID: projectID, path: p})
		}
	}
	return keys
}

func (g *Git) projectIDs() []string {
	g.mu.RLock()
	defer g.mu.RUnlock()
	ids := make([]string, 0, len(g.projects))
	for id := range g.projects {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	return ids
}

// refresh reconciles project id, re-resolves its base, and then refreshes every
// worktree's status, waiting for each step so the statuses see the new base.
func (g *Git) refresh(ctx context.Context, id string) error {
	if err := g.sched.wait(ctx, jobKey{kind: jobReconcile, projectID: id}); err != nil {
		return err
	}
	if err := g.sched.wait(ctx, jobKey{kind: jobBase, projectID: id}); err != nil {
		return err
	}
	return g.sched.wait(ctx, g.statusKeys(id)...)
}

// --- intents ---------------------------------------------------------------------

// Register implements Registry.
func (g *Git) Register(ctx context.Context, path string) (Project, error) {
	if path == "" {
		return Project{}, fmt.Errorf("%w: path is required", ErrInvalidArgument)
	}
	dir, err := resolveDir(path)
	if err != nil {
		return Project{}, err
	}
	if !fsx.Within(g.root, dir) {
		return Project{}, outsideRoot(path)
	}
	mainPath, isGit, err := g.projectRoot(ctx, path, dir)
	if err != nil {
		return Project{}, err
	}
	// A linked worktree under home can belong to a repository outside it.
	if !fsx.Within(g.root, mainPath) {
		return Project{}, outsideRoot(mainPath)
	}
	m := &projectMeta{
		Path: mainPath, Name: filepath.Base(mainPath),
		RegisteredAt: g.now().Truncate(time.Millisecond), Git: isGit,
	}

	g.mu.Lock()
	var exists bool
	m.ID, exists = g.idForLocked(mainPath) // by path: a moved project keeps its id (moved.go)
	st := &projectState{wts: map[string]*wtSlot{}}
	if !exists {
		st.meta.Store(m)
		g.projects[m.ID] = st
	}
	g.mu.Unlock()

	if !exists {
		if _, err := g.db.ExecContext(ctx,
			`INSERT INTO projects (id, path, name, registered_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
			m.ID, m.Path, m.Name, m.RegisteredAt.UnixMilli()); err != nil {
			g.mu.Lock()
			if g.projects[m.ID] == st {
				delete(g.projects, m.ID)
			}
			g.mu.Unlock()
			return Project{}, fmt.Errorf("project: register %s: %w", mainPath, err)
		}
		// No publish here: the first reconcile always publishes ProjectUpdated (its
		// worktree set changes from empty), so watchers never see a worktree-less project.
		g.log.Info("project registered", "id", m.ID, "path", m.Path)
	}
	if err := g.refresh(ctx, m.ID); err != nil {
		return Project{}, err
	}
	r, ok := g.Snapshot().Project(m.ID)
	if !ok {
		return Project{}, fmt.Errorf("%w: project %s was unregistered concurrently", ErrNotFound, m.ID)
	}
	return r, nil
}

// outsideRoot is Register's error for a path outside the allowed root.
func outsideRoot(path string) error {
	return fmt.Errorf("%w: %s is outside your home directory", ErrInvalidArgument, path)
}

// projectRoot returns the project directory to register for path (resolved to dir):
// the main worktree of the git repository containing it, else dir itself as a project
// without git when path names a directory.
func (g *Git) projectRoot(ctx context.Context, path, dir string) (root string, isGit bool, err error) {
	out, err := g.runner.Run(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		if !isNotARepository(err) {
			return "", false, fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
		}
		if fi, serr := os.Stat(path); serr != nil || !fi.IsDir() {
			return "", false, fmt.Errorf("%w: %s is not a directory", ErrInvalidArgument, path)
		}
		return dir, false, nil
	}
	mainPath, err := mainWorktreeFromCommonDir(string(out))
	if err != nil {
		return "", false, err
	}
	if real, err := filepath.EvalSymlinks(mainPath); err == nil {
		mainPath = real
	}
	return mainPath, true, nil
}

// resolveDir makes path absolute, resolves symlinks (git reports real paths, and on
// macOS /tmp and /var are symlinks), and maps a file to its directory.
func resolveDir(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	real, err := filepath.EvalSymlinks(abs)
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("%w: %s does not exist", ErrInvalidArgument, abs)
	}
	if err != nil {
		return "", fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	fi, err := os.Stat(real)
	if err != nil {
		return "", fmt.Errorf("%w: %s: %w", ErrInvalidArgument, path, err)
	}
	if !fi.IsDir() {
		real = filepath.Dir(real)
	}
	return real, nil
}

// Unregister implements Registry.
func (g *Git) Unregister(ctx context.Context, id string) error { return g.UnregisterAt(ctx, id, "") }

// UnregisterAt is Unregister of a project that is still at path, where whoever removes it read it
// ("" for wherever it is). A removal records the project for its undo before it unregisters it,
// and a locate that finished in between would leave that record at the folder the project left:
// it is refused as changed then, and the locate stands.
func (g *Git) UnregisterAt(ctx context.Context, id, path string) error {
	st, routed, err := g.unregister(ctx, id, path)
	if err != nil {
		return err
	}
	var repoDir string
	if st != nil {
		repoDir = st.meta.Load().Path
	}
	if routed {
		g.fs.sync(ctx) // the stream may drop the project's directories
	}
	if g.catFiles != nil && repoDir != "" {
		g.catFiles.closeRepo(repoDir)
	}
	g.compareCache.forgetProject(id)
	g.refsCache.forget(id)
	g.refSums.forget(id)
	g.snapCache.forget(id)
	g.forgetDetails(id)
	g.fetches.forget(id)
	g.asked.forget(id)
	g.log.Info("project unregistered", "id", id)
	g.commitGitStatus(id, "", func(*Snapshot) []Event { return []Event{ProjectRemoved{ID: id}} })
	return nil
}

// unregister deletes project id's row and forgets it, refusing one that is not at path (when
// set). It holds renameMu, as a locate or a restore does for its write: one of them is whole
// before the other begins, so that a locate never stores the move of a project that is going,
// and memory and the database agree on where it is (moved.go).
func (g *Git) unregister(ctx context.Context, id, path string) (st *projectState, routed bool, err error) {
	g.renameMu.Lock()
	defer g.renameMu.Unlock()
	if cur := g.project(id); cur != nil && path != "" {
		if m := cur.meta.Load(); m.Path != path {
			return nil, false, refuse.Changed("%w: project %s was located at %s since it was read at %s; remove it again",
				ErrFailedPrecondition, m.Name, m.Path, path)
		}
	}
	res, err := g.db.ExecContext(ctx, `DELETE FROM projects WHERE id = ?`, id)
	if err != nil {
		return nil, false, fmt.Errorf("project: unregister %s: %w", id, err)
	}
	g.mu.Lock()
	st, inMem := g.projects[id]
	delete(g.projects, id)
	for dir, t := range g.routes {
		if t.projectID == id {
			delete(g.routes, dir)
			routed = true
		}
	}
	g.mu.Unlock()
	if n, _ := res.RowsAffected(); n == 0 && !inMem {
		return nil, false, errNoProject(id)
	}
	return st, routed, nil
}

// Refresh implements Registry.
func (g *Git) Refresh(ctx context.Context, id string) error {
	ids := []string{id}
	if id == "" {
		ids = g.projectIDs()
	} else if g.project(id) == nil {
		return errNoProject(id)
	}
	for _, id := range ids {
		if err := g.refresh(ctx, id); err != nil {
			return err
		}
		g.republishMainFreshness(id)
	}
	return nil
}

// republishMainFreshness publishes the main worktree's updated RefreshedAt after an
// explicit Refresh when status was otherwise unchanged within republishAfter, so the
// project title's "refreshed just now" always moves on user refresh.
func (g *Git) republishMainFreshness(projectID string) {
	st := g.project(projectID)
	if st == nil {
		return
	}
	m := st.meta.Load()
	if !m.Git {
		return
	}
	slot := g.slot(projectID, m.Path)
	if slot == nil {
		return
	}
	cur := slot.cur.Load()
	if cur.Status.RefreshedAt.IsZero() || !g.publishedBefore(projectID, m.Path, cur.Status.RefreshedAt) {
		return
	}
	g.commit(func(s *Snapshot) []Event {
		if w, ok := s.Worktree(projectID, m.Path); ok {
			return []Event{WorktreeUpdated{Worktree: w}}
		}
		return nil
	})
}

// CreateWorktree implements GitChanges.
func (g *Git) CreateWorktree(ctx context.Context, opts CreateWorktreeOptions) (Worktree, error) {
	st := g.project(opts.ProjectID)
	if st == nil {
		return Worktree{}, errNoProject(opts.ProjectID)
	}
	m := st.meta.Load()
	if err := requireGit(m); err != nil {
		return Worktree{}, err
	}
	if err := requireFolder(m); err != nil {
		return Worktree{}, err
	}
	if opts.Branch == "" {
		return Worktree{}, fmt.Errorf("%w: branch is required", ErrInvalidArgument)
	}
	if _, err := g.runner.Run(ctx, m.Path, "check-ref-format", "--branch", opts.Branch); err != nil {
		return Worktree{}, fmt.Errorf("%w: invalid branch name %q", ErrInvalidArgument, opts.Branch)
	}
	// Read origin now rather than m.GitHubSlug, which is empty until the project's
	// first reconcile after a daemon start.
	slug := ""
	originURL, originErr := g.runner.Run(ctx, m.Path, "remote", "get-url", "origin")
	if originErr == nil {
		slug = ParseGitHubSlug(string(trimNL(originURL)))
	}
	path := filepath.Clean(defaultWorktreePath(g.wtRoot, g.worktreeDirKey(m, slug), opts.Branch))
	if opts.Path != "" {
		if !InsideRoot(opts.Path, g.wtRoot) {
			return Worktree{}, fmt.Errorf("%w: worktree path %s is outside %s", ErrInvalidArgument, opts.Path, g.wtRoot)
		}
		path = filepath.Clean(opts.Path)
	}

	ctx, cancel := context.WithTimeout(ctx, WorktreeTimeout)
	defer cancel()
	g.dropStaleWorktrees(ctx, m, path, opts.Branch)
	if err := requireFree(path); err != nil {
		return Worktree{}, err
	}
	local := g.refExists(ctx, m.Path, "refs/heads/"+opts.Branch)
	remote := g.refExists(ctx, m.Path, "refs/remotes/origin/"+opts.Branch)
	probed := false
	if !local && !remote && opts.BaseRef == "" && opts.Fetch && opts.ProbeOrigin && originErr == nil {
		// The caller's own branch name, which no ref here has: origin may have it
		// unfetched, and making it anew from the base would hide origin's work.
		probed = true
		g.fetchReported(ctx, m, "origin", opts.Branch, opts, func(err error) {
			if missingRemoteRef(err) {
				g.log.Debug("origin has no such branch; making it new", "project", m.ID, "branch", opts.Branch)
				return
			}
			g.log.Warn("asking origin for the branch failed; making it new", "project", m.ID, "branch", opts.Branch, "err", err)
			opts.Fetch = false // origin is unreachable: do not wait for the base's fetch as well
		})
		remote = g.refExists(ctx, m.Path, "refs/remotes/origin/"+opts.Branch)
	}
	add := func() error {
		_, err := g.runListing(ctx, m.Path, "worktree", "add", path, opts.Branch)
		return err
	}
	base := ""     // the start point of a new branch
	upstream := "" // of a new branch, when it gets one
	adding := WorktreeEvent{Kind: WorktreeAdding, Path: path, Branch: opts.Branch}
	switch {
	case local:
	case remote && opts.BaseRef == "":
		// git's DWIM: create <branch> tracking origin/<branch>.
		if opts.Fetch && !probed {
			g.fetchStartPoint(ctx, m, "origin/"+opts.Branch, opts)
		}
		upstream = "origin/" + opts.Branch
		adding.Head = g.revParse(ctx, m.Path, "refs/remotes/origin/"+opts.Branch)
	default:
		if err := g.ensureBorn(ctx, m, opts.BaseRef); err != nil {
			return Worktree{}, err
		}
		base = g.startPoint(ctx, m, opts)
		// --no-track: branching from origin/main must not make origin/main the
		// upstream, or ahead/behind and `git push` would target main. The exception is
		// a base of origin/<branch> itself (pr.task findings checking out a pull
		// request's branch): that is the branch's own upstream, so track it, and
		// ahead/behind, pull and a bare push work from the start. git's DWIM would do
		// the same, but it silently branches from the default branch when
		// origin/<branch> is missing, where an explicit base fails. git refuses
		// --track ("starting point is not a branch") when origin's fetch refspec does
		// not map the ref (a single-branch clone that fetched it by an explicit
		// refspec); the branch then has no upstream, as before.
		adding.Head = g.revParse(ctx, m.Path, base)
		if base == "origin/"+opts.Branch && g.originFetches(ctx, m.Path, "refs/remotes/"+base) {
			upstream = base
		} else {
			add = func() error { return g.addNewBranch(ctx, m, opts.Branch, path, base, adding.Head) }
		}
	}
	opts.report(adding)
	// Killed, git cannot clean up after itself. Subscribers may have seen the worktree
	// by then (registerCreatedWorktree publishes it before its status is known, and a
	// reconcile may list it), so once it is gone from disk its slot goes too, with the
	// events a reconcile sends for a removed worktree. A worktree undoAdd could not
	// remove keeps its slot: it is still there.
	undo := func() {
		if ctx.Err() != nil {
			bg := context.WithoutCancel(ctx)
			if err := g.undoAdd(bg, m, AbandonWorktreeOptions{Path: path, Branch: adding.Branch, Head: adding.Head}); err != nil {
				g.log.Warn("a killed worktree add left something behind", "project", m.ID, "path", path, "err", err)
				return
			}
			g.dropUndoneWorktree(bg, st, m.ID, path)
		}
	}
	if upstream != "" {
		if err := g.trackBranch(ctx, m, opts.Branch, upstream); err != nil {
			undo()
			return Worktree{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
	}
	if err := add(); err != nil {
		if ctx.Err() == nil && upstream != "" {
			// git checks the path before it makes a branch; this one was made first.
			g.deleteUntouchedBranch(ctx, m, opts.Branch, adding.Head)
		}
		undo()
		return Worktree{}, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	g.refsCache.invalidate(m.ID)
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	g.log.Info("worktree created", "project", m.ID, "path", path, "branch", opts.Branch, "base", base)
	head := g.recordMade(ctx, m.ID, path) // before registering/status, so its snapshot has it Managed
	// Re-read metadata in case ensureBorn ran a refresh above.
	m = st.meta.Load()
	if m.DefaultBranch == "" {
		// Before the first reconcile, DefaultBranch and base are not known yet.
		if err := g.refresh(ctx, m.ID); err != nil {
			undo()
			return Worktree{}, err
		}
	} else {
		if err := g.registerCreatedWorktree(ctx, st, m, path, opts.Branch, head, opts.Fetch); err != nil {
			undo()
			return Worktree{}, err
		}
	}
	wt, ok := g.Snapshot().Worktree(m.ID, path)
	if !ok {
		// Fall back to a full reconcile if an external race dropped the slot.
		if err := g.refresh(ctx, m.ID); err != nil {
			undo()
			return Worktree{}, err
		}
		wt, ok = g.Snapshot().Worktree(m.ID, path)
	}
	if !ok {
		return Worktree{}, fmt.Errorf("project: created worktree %s is missing from git worktree list", path)
	}
	wt.StartPoint = base
	return wt, nil
}

// registerCreatedWorktree adds a newly created worktree slot and its fs routes directly,
// waits for jobBase only if unset or if CreateWorktree fetched a start point, and waits
// only for the new worktree's status (rather than reconciling and refreshing every
// existing worktree in the project).
func (g *Git) registerCreatedWorktree(ctx context.Context, st *projectState, m *projectMeta, path, branch, head string, fetched bool) error {
	admin, _ := readGitFile(path)
	g.mu.Lock()
	if g.projects[m.ID] != st {
		g.mu.Unlock()
		return fmt.Errorf("%w: project %s was unregistered concurrently", ErrNotFound, m.ID)
	}
	slot := st.wts[path]
	if slot == nil {
		slot = g.newSlot()
		slot.cur.Store(&Worktree{ProjectID: m.ID, Path: path, Branch: branch, Head: head})
		st.wts[path] = slot
	}
	slot.admin = admin
	slot.gitDir = admin
	g.routes[path] = watchTarget{kind: wkRoot, projectID: m.ID, wtPath: path}
	if admin != "" {
		g.routes[admin] = watchTarget{kind: wkLinkedAdmin, projectID: m.ID, wtPath: path}
		g.routes[filepath.Join(admin, "logs")] = watchTarget{kind: wkLinkedLogs, projectID: m.ID, wtPath: path}
	}
	g.mu.Unlock()

	// Published now, before its status: a failed wait below leaves the slot to
	// CreateWorktree's undo, which removes the worktree from disk and then tells
	// subscribers (dropUndoneWorktree).
	g.fs.sync(ctx)
	g.commitGitStatus(m.ID, "", projectUpdated(m.ID))
	g.snapCache.markDirty(m.ID)
	if st.base.Load() == nil || fetched {
		if err := g.sched.wait(ctx, jobKey{kind: jobBase, projectID: m.ID}); err != nil {
			return err
		}
	}
	return g.sched.wait(ctx, jobKey{kind: jobStatus, projectID: m.ID, path: path})
}

// dropUndoneWorktree forgets a worktree CreateWorktree made and then removed from disk
// (undoAdd): its slot and watch routes go, and subscribers get what reconcile sends
// for a worktree that left the list, WorktreeRemoved then ProjectUpdated, so nobody
// keeps one they were shown. Nothing is sent when no slot was added for it. A
// reconcile is queued (low priority) because one whose listing ran before undoAdd can
// commit after this and add the slot back; the queued one lists after undoAdd.
func (g *Git) dropUndoneWorktree(ctx context.Context, st *projectState, id, path string) {
	g.mu.Lock()
	if g.projects[id] != st || st.wts[path] == nil {
		g.mu.Unlock()
		return
	}
	delete(st.wts, path)
	for dir, t := range g.routes {
		if t.projectID == id && t.wtPath == path {
			delete(g.routes, dir)
		}
	}
	g.mu.Unlock()
	g.forgetDetails(id, path)
	g.fs.sync(ctx)
	g.commitGitStatus(id, "", func(s *Snapshot) []Event {
		return append([]Event{WorktreeRemoved{ProjectID: id, Path: path}}, projectUpdated(id)(s)...)
	})
	g.snapCache.markDirty(id)
	g.sched.requestPrio(jobKey{kind: jobReconcile, projectID: id}, prioLow)
}

// ensureBorn makes the empty initial commit in the main checkout when it has no
// commit yet and the new worktree would branch from that unborn branch: the default
// base, or an explicit base naming the checkout's own branch. A `git init` folder
// (or one whose Add-project initial commit failed) otherwise fails `git worktree add`
// with "invalid reference: main", which a user cannot be asked to understand. The
// commit is harmless and is what Add project makes; the project is refreshed after it
// so DefaultBranch, refs and the main worktree's head see the commit. Any other
// base is left to git.
func (g *Git) ensureBorn(ctx context.Context, m *projectMeta, base string) error {
	if g.refExists(ctx, m.Path, "HEAD") {
		return nil
	}
	out, err := g.runner.Run(ctx, m.Path, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return nil // detached from nothing: not the unborn-branch case
	}
	unborn := string(trimNL(out))
	if unborn == "" || (base != "" && base != unborn && base != "refs/heads/"+unborn) {
		return nil
	}
	if err := g.commitEmptyRoot(ctx, m.Path, unborn); err != nil {
		return fmt.Errorf("%w: %s has no commits yet and the initial commit failed: %w", ErrFailedPrecondition, m.Name, err)
	}
	g.log.Info("initial commit made for unborn branch", "project", m.ID, "path", m.Path, "branch", unborn)
	if err := g.refresh(ctx, m.ID); err != nil {
		return err
	}
	return nil
}

// commitEmptyRoot points the unborn branch at a new root commit of the empty tree,
// with plumbing: `git commit --allow-empty` would commit whatever the user staged in
// their checkout and run their hooks and signing (fuzz finding git 5). The index is
// left alone, so staged files stay staged; update-ref's empty old value refuses a
// branch someone made meanwhile.
func (g *Git) commitEmptyRoot(ctx context.Context, dir, branch string) error {
	tree, err := g.runner.Run(ctx, dir, "hash-object", "-w", "-t", "tree", os.DevNull)
	if err != nil {
		return err
	}
	commit, err := g.runner.Run(ctx, dir, "commit-tree", "--no-gpg-sign", "-m", initialCommitMessage, string(trimNL(tree)))
	if err != nil {
		return err
	}
	_, err = g.runner.Run(ctx, dir, "update-ref", "-m", "commit (initial): "+initialCommitMessage, "refs/heads/"+branch, string(trimNL(commit)), "")
	return err
}

// originFetches reports whether one of origin's configured fetch refspecs writes the
// remote-tracking ref ref (git sets up --track only for such a ref).
func (g *Git) originFetches(ctx context.Context, dir, ref string) bool {
	out, err := g.runner.Run(ctx, dir, "config", "--get-all", "remote.origin.fetch")
	if err != nil {
		return false
	}
	for spec := range strings.Lines(string(out)) {
		if refspecWrites(strings.TrimSpace(spec), ref) {
			return true
		}
	}
	return false
}

// refspecWrites reports whether the fetch refspec spec ("[+]src:dst", dst with at most
// one "*") writes ref. Negative refspecs ("^…") and refspecs without a destination
// write nothing.
func refspecWrites(spec, ref string) bool {
	spec = strings.TrimPrefix(spec, "+")
	_, dst, ok := strings.Cut(spec, ":")
	if !ok || strings.HasPrefix(spec, "^") || dst == "" {
		return false
	}
	pre, post, glob := strings.Cut(dst, "*")
	if !glob {
		return dst == ref
	}
	return len(ref) > len(pre)+len(post) && strings.HasPrefix(ref, pre) && strings.HasSuffix(ref, post)
}

// fetchStartPoint fetches ref's branch from its remote when ref is a remote-tracking
// ref ("<remote>/<branch>" for a configured remote), so a new branch starts at the
// remote's current tip. Anything else (a local branch, a sha, a tag) is left alone.
// The fetch is bounded by StartFetchTimeout. A failure is logged and ignored: the
// worktree is then created from the existing, possibly stale, ref.
func (g *Git) fetchStartPoint(ctx context.Context, m *projectMeta, ref string, opts CreateWorktreeOptions) {
	remotes, err := g.remoteNames(ctx, m)
	if err != nil {
		g.log.Warn("fetch before worktree: listing remotes failed", "project", m.ID, "ref", ref, "err", err)
		return
	}
	remote, branch := splitRemoteRef(remotes, ref)
	if remote == "" {
		return
	}
	g.fetchReported(ctx, m, remote, branch, opts, func(err error) {
		g.log.Warn("fetch before worktree failed; using the existing ref", "project", m.ID, "ref", ref, "err", err)
	})
}

// fetchReported is fetchRemoteBranch told through opts.Progress: started, then ended with
// what the caller shows. failed is called with a failure, which goes no further: the
// existing ref is used. A remote without the branch is told as Missing, not as a failure
// (the local branch is used, and nothing is stale).
func (g *Git) fetchReported(ctx context.Context, m *projectMeta, remote, branch string, opts CreateWorktreeOptions, failed func(error)) {
	ref := remote + "/" + branch
	opts.report(WorktreeEvent{Kind: WorktreeFetchStarted, Remote: remote, Ref: ref})
	end := WorktreeEvent{Kind: WorktreeFetchEnded, Remote: remote, Ref: ref}
	if err := g.fetchRemoteBranch(ctx, m, remote, branch); err != nil {
		failed(err)
		if missingRemoteRef(err) {
			end.Missing = true
		} else {
			end.Err, end.RefAt = err, g.refTime(ctx, m, "refs/remotes/"+ref)
		}
	}
	opts.report(end)
}

// refTime is the commit time of ref's tip; zero when there is no such ref.
func (g *Git) refTime(ctx context.Context, m *projectMeta, ref string) time.Time {
	out, err := g.runner.Run(ctx, m.Path, "log", "-1", "--format=%ct", ref, "--")
	if err != nil {
		return time.Time{}
	}
	sec, err := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64)
	if err != nil {
		return time.Time{}
	}
	return time.Unix(sec, 0)
}

// remoteNames lists the project's configured remotes.
func (g *Git) remoteNames(ctx context.Context, m *projectMeta) ([]string, error) {
	out, err := g.runner.Run(ctx, m.Path, "remote")
	if err != nil {
		return nil, err
	}
	return strings.Fields(string(out)), nil
}

// fetchRemoteBranch is FetchBranch in m's repository, bounded by StartFetchTimeout.
func (g *Git) fetchRemoteBranch(ctx context.Context, m *projectMeta, remote, branch string) error {
	ctx, cancel := context.WithTimeout(ctx, StartFetchTimeout)
	defer cancel()
	return g.FetchBranch(ctx, m.Path, remote, branch)
}

// splitRemoteRef splits ref into (remote, branch) when it starts with "<remote>/" for
// one of remotes, preferring the longest remote name (names may contain "/"). It
// returns empty strings when ref names no remote branch.
func splitRemoteRef(remotes []string, ref string) (remote, branch string) {
	for _, r := range remotes {
		if b, ok := strings.CutPrefix(ref, r+"/"); ok && b != "" && b != "HEAD" && len(r) > len(remote) {
			remote, branch = r, b
		}
	}
	return remote, branch
}

// ListRefs implements GitReader.
func (g *Git) ListRefs(ctx context.Context, projectID string) (Refs, error) {
	st := g.project(projectID)
	if st == nil {
		return Refs{}, errNoProject(projectID)
	}
	m := st.meta.Load()
	if err := requireGit(m); err != nil {
		return Refs{}, err
	}
	if cached, gen, ok := g.refsCache.get(projectID, g.now()); ok {
		return cached, nil
	} else {
		out, err := g.runner.Run(ctx, m.Path, "for-each-ref", refsFormat, "refs/heads", "refs/remotes")
		if err != nil {
			return Refs{}, fmt.Errorf("project: list refs of %s: %w", m.ID, err)
		}
		refs := parseRefs(out)
		// DefaultBranch is empty until the project's first reconcile after a daemon start.
		def := m.DefaultBranch
		if def == "" {
			_, err := g.runner.Run(ctx, m.Path, "remote", "get-url", "origin")
			def = g.defaultBranch(ctx, m.Path, "", err == nil)
		}
		refs.DefaultRef, refs.DefaultBranch = def, def
		_, local := slices.BinarySearch(refs.Local, def)
		if _, remote := slices.BinarySearch(refs.Remote, "origin/"+def); remote && !local {
			refs.DefaultRef = "origin/" + def
		}
		if g.project(projectID) == st {
			g.refsCache.put(projectID, gen, refs, g.now())
		}
		return refs, nil
	}
}

func (g *Git) refExists(ctx context.Context, dir, ref string) bool {
	_, err := g.runner.Run(ctx, dir, "rev-parse", "--verify", "--quiet", ref)
	return err == nil
}

// SetRemoving has f told of every worktree right before RemoveWorktree removes it, whoever asks:
// the artifact store keeps what a saved artifact in it holds. f may take its time; it must not
// call the store back.
func (g *Git) SetRemoving(f func(path string)) { g.removing.Store(&f) }

// RemoveWorktree implements GitChanges.
func (g *Git) RemoveWorktree(ctx context.Context, opts RemoveWorktreeOptions) error {
	st := g.project(opts.ProjectID)
	if st == nil {
		return errNoProject(opts.ProjectID)
	}
	m := st.meta.Load()
	if err := requireGit(m); err != nil {
		return err
	}
	path := resolved(filepath.Clean(opts.Path))
	wt, ok := g.Snapshot().Worktree(m.ID, path)
	if !ok {
		return errNoWorktree(opts.Path, m.Name)
	}
	if wt.IsMain {
		return fmt.Errorf("%w: cannot remove the main worktree", ErrInvalidArgument)
	}
	if f := g.removing.Load(); f != nil {
		(*f)(path)
	}
	// git deletes the checkout's files, which takes a while for many of them, and only then forgets
	// it: one stopped halfway leaves a checkout with half its files that a second remove without
	// force refuses for its changes. So a caller who leaves (a closed page, an interrupted CLI)
	// does not stop it: it goes on to its end.
	return detached.Do(ctx, WorktreeTimeout, "Removing "+path, "worktree.list", func(ctx context.Context) error {
		return g.removeWorktree(ctx, m, wt, path, opts)
	})
}

// removeWorktree is RemoveWorktree once its checks passed.
func (g *Git) removeWorktree(ctx context.Context, m *projectMeta, wt Worktree, path string, opts RemoveWorktreeOptions) error {
	args := []string{"worktree", "remove"}
	if opts.Force {
		args = append(args, "--force")
	}
	args = append(args, path)
	if _, err := g.runListing(ctx, m.Path, args...); err != nil {
		if opts.Force {
			return fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
		// git refuses a worktree with modified or untracked files: read its status
		// again, so the caller can show what --force would delete.
		if werr := g.sched.wait(ctx, jobKey{kind: jobStatus, projectID: m.ID, path: path}); werr != nil {
			return fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
		now, ok := g.Snapshot().Worktree(m.ID, path)
		if ok && now.Status.HasUncommitted() {
			return &UncommittedError{Worktrees: []Worktree{now}}
		}
		if !ok || now.Status.Error != "" || !refusedForSubmodules(err) || !g.submodulesSafe(ctx, path) {
			return fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
		// git refuses any worktree with an initialized submodule, clean or not (fuzz
		// finding git 8). Clean (status counts a modified or untracked submodule) and
		// nothing in a submodule that its remote lacks: --force loses nothing.
		g.log.Info("worktree has submodules and nothing to lose; removing with --force", "project", m.ID, "path", path)
		if _, err := g.runListing(ctx, m.Path, "worktree", "remove", "--force", path); err != nil {
			return fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
	}
	g.log.Info("worktree removed", "project", m.ID, "path", path)
	g.forgetMade(ctx, g.now(), path)
	if opts.Removed != nil {
		opts.Removed(wt)
	}
	if opts.DeleteBranch || opts.DeleteMadeBranch != "" {
		// After the reconcile below, which says nothing when the watcher has had one run
		// since the checkout went: that one saw the branch still there.
		defer g.settleRefs(ctx, m.ID)
	}
	var branchErr error
	if opts.DeleteBranch && wt.Branch != "" {
		branchErr = g.deleteRemovedBranch(ctx, m, wt.Branch, opts.Force)
	}
	if opts.DeleteMadeBranch != "" {
		g.deleteUntouchedBranch(ctx, m, opts.DeleteMadeBranch, wt.CreatedHead)
	}
	g.refsCache.invalidate(m.ID)
	if err := g.sched.wait(ctx, jobKey{kind: jobReconcile, projectID: m.ID}); err != nil {
		return errors.Join(branchErr, err)
	}
	return branchErr
}

// deleteRemovedBranch deletes the branch of a worktree RemoveWorktree just removed:
// with force whatever it holds, else only when it is merged into the default branch
// (unmergedTip, the DeleteBranch rule; fuzz finding git 2: it was always `branch -D`).
// A branch kept is an error that says the worktree is gone and why the branch is not.
func (g *Git) deleteRemovedBranch(ctx context.Context, m *projectMeta, branch string, force bool) error {
	if !force {
		tip := g.revParse(ctx, m.Path, "refs/heads/"+branch)
		if tip == "" {
			return nil // already gone
		}
		n, base, err := g.unmergedTip(ctx, m, tip)
		switch {
		case err != nil:
			return fmt.Errorf("%w: worktree removed, but kept branch %s: %w (code-foundry git branch delete %s --project %s --force deletes it)", ErrFailedPrecondition, branch, err, branch, m.ID)
		case n > 0:
			g.log.Info("branch kept: not merged", "project", m.ID, "branch", branch, "commits", n, "base", base)
			return fmt.Errorf("%w: worktree removed, but kept branch %s: it has %s not in %s (code-foundry git branch delete %s --project %s --force deletes it)",
				ErrFailedPrecondition, branch, commits(n), base, branch, m.ID)
		}
	}
	if err := g.deleteBranchRef(ctx, m, branch); err != nil {
		return fmt.Errorf("%w: worktree removed, but deleting branch %s failed: %w", ErrFailedPrecondition, branch, err)
	}
	g.log.Info("branch deleted", "project", m.ID, "branch", branch, "force", force)
	return nil
}

// --- jobs ------------------------------------------------------------------------

func (g *Git) runJob(ctx context.Context, k jobKey) {
	start := time.Now()
	defer func() {
		g.log.Debug("job done", "job", k.kind.String(), "project", k.projectID, "worktree", k.path,
			"took", time.Since(start).Round(time.Millisecond))
	}()
	switch k.kind {
	case jobReconcile:
		g.reconcile(ctx, k.projectID)
	case jobStatus:
		g.status(ctx, k.projectID, k.path)
		g.detailAfterStatus(k.projectID, k.path)
	case jobDetail:
		g.detail(ctx, k.projectID, k.path)
	case jobBase:
		g.resolveBase(ctx, k.projectID)
	case jobFiles:
		g.flushFiles(ctx, k)
	case jobBaseCounts:
		g.baseCountsBatch(ctx, k.projectID)
	case jobUpstreams:
		g.upstreamsCheck(ctx, k.projectID)
	case jobRefs:
		bus.Publish(g.bus, CheckoutChanged{ProjectID: k.projectID})
	}
}

// reconcile re-lists a project's worktrees and metadata, syncs slots and fs routes,
// publishes, then requests jobBase, which re-resolves the base. jobBase refreshes the
// status of every worktree only when the base moved (and of new worktrees always), so
// a caller that needs statuses refreshed requests them itself (eventKeys, pollWorktrees).
func (g *Git) reconcile(ctx context.Context, id string) {
	g.refsCache.invalidate(id)
	st := g.project(id)
	if st == nil {
		return
	}
	prev := st.meta.Load()
	next := *prev
	next.Error, next.FolderGone = "", false
	var listed []listedWorktree
	listedAt := g.now()
	isGit, err := probeGit(next.Path)
	switch {
	case err != nil:
	case isGit:
		next.Git = true
		listed, err = g.inspect(ctx, &next)
	default:
		listed = plainCheckout(&next) // no git command for a project without git
	}
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		next.Error, next.FolderGone = err.Error(), errors.Is(err, errFolderGone)
		listed = nil
		// Warned once per failure: a failed project's directory stays watched, so a
		// broken repository in a busy tree retries on every write.
		if next.Error != prev.Error {
			g.log.Warn("reconcile failed", "project", id, "path", next.Path, "err", err)
		} else {
			g.log.Debug("reconcile failed again", "project", id, "path", next.Path, "err", err)
		}
	}
	// A project that gained (or lost) .git reseeds its worktree from the listing, so
	// the first event after the flip already carries the branch.
	gitChanged := next.Git != prev.Git

	// Resolve linked worktrees' admin dirs, and the main worktree's git dir, outside
	// the lock (file reads).
	admins := make(map[string]string, len(listed))
	for _, l := range listed[min(1, len(listed)):] {
		if a, err := readGitFile(l.Path); err == nil {
			admins[l.Path] = a
		}
	}
	var mainGitDir string
	if len(listed) > 0 && next.Git {
		mainGitDir = worktreeAdminDir(listed[0].Path)
	}

	g.mu.Lock()
	// Unregistered, or moved while this read the old folder (moved.go): the move's own
	// reconcile reads the new one.
	if g.projects[id] != st || st.meta.Load().Path != prev.Path {
		g.mu.Unlock()
		return
	}
	var (
		removed    []string
		setChanged bool
		seen       = make(map[string]bool, len(listed))
		wwts       = make([]watchWorktree, 0, len(listed))
	)
	for i, l := range listed {
		seen[l.Path] = true
		isMain := i == 0
		slot := st.wts[l.Path]
		if slot == nil || gitChanged || staleHydrated(st, slot, l) {
			slot = g.newSlot()
			slot.cur.Store(&Worktree{
				ProjectID: id, Path: l.Path, Branch: l.Branch, Head: l.Head, IsMain: isMain, Detached: l.Detached,
			})
			st.wts[l.Path] = slot
			setChanged = true
		}
		slot.admin = admins[l.Path]
		slot.gitDir = slot.admin
		if isMain {
			slot.gitDir = mainGitDir
		}
		wwts = append(wwts, watchWorktree{path: l.Path, isMain: isMain, admin: slot.admin})
	}
	for p, slot := range st.wts {
		if !seen[p] {
			// A worktree created by CreateWorktree after this reconcile's listing started
			// will not be in `listed` yet; keep its slot and watch routes intact (same
			// listedAt guard as staleMadeLocked).
			if made, ok := g.made[p]; ok && made.projectID == id && made.at.After(listedAt) {
				wwts = append(wwts, watchWorktree{path: p, isMain: false, admin: slot.admin})
				continue
			}
			delete(st.wts, p)
			removed = append(removed, p)
			setChanged = true
		}
	}
	var stale []string // records of worktrees git no longer lists (made.go)
	if next.Error == "" && next.Git {
		stale = g.staleMadeLocked(id, seen, listedAt)
	}
	next.Name = renamedLocked(st, prev)
	next.IncludeIgnored = keptIncludesLocked(st, prev)
	metaChanged := !next.equal(st.meta.Load())
	if metaChanged {
		st.meta.Store(&next)
	}
	firstPublish := st.hydrated
	st.hydrated = false
	wasCached := st.cached
	if next.Error == "" {
		st.cached = false
	}
	var want map[string]watchTarget
	switch {
	case next.Error != "":
		// Only the project's directory, which may not exist: its return (a re-clone, a
		// move back of it or of a parent) or a write below it reconciles again
		// (wkErrorRoot). The poll stays the backstop.
		want = map[string]watchTarget{next.Path: {kind: wkErrorRoot, projectID: id, wtPath: next.Path}}
	case next.Git:
		want = desiredWatches(id, next.Path, next.commonDir(), wwts)
	default:
		want = map[string]watchTarget{next.Path: {kind: wkPlainRoot, projectID: id, wtPath: next.Path}}
	}
	for dir, t := range g.routes {
		if t.projectID == id && want[dir] != t {
			delete(g.routes, dir)
		}
	}
	for dir, t := range want {
		g.routes[dir] = t
	}
	g.mu.Unlock()
	g.forgetMade(ctx, listedAt, stale...)
	if len(removed) > 0 {
		g.forgetDetails(id, removed...)
	}

	// A worktree root may have appeared outside the stream's paths. Synced even when
	// the routes did not change, so a stream that failed to start is retried; sync
	// recreates the stream only when its paths differ, so otherwise it costs a
	// round trip to the watcher's goroutine.
	g.fs.sync(ctx)

	if metaChanged || setChanged || firstPublish || wasCached != st.cached {
		g.commitGitStatus(id, "", func(s *Snapshot) []Event {
			var evs []Event
			for _, p := range removed {
				evs = append(evs, WorktreeRemoved{ProjectID: id, Path: p})
			}
			return append(evs, projectUpdated(id)(s)...)
		})
	}
	if next.Error == "" && (metaChanged || setChanged) {
		g.snapCache.markDirty(id)
	}
	if next.Git {
		g.sched.requestPrio(jobKey{kind: jobBase, projectID: id}, prioLow)
	}
}

// staleHydrated reports whether slot still holds the last run's worktree (st is cached)
// and the listing disagrees with it on what is checked out: a worktree that switched
// branch, moved HEAD or detached while the daemon was down. Reconcile reseeds such a
// slot from the listing, as it does a new one, so the snapshot that clears Cached
// already carries the live branch; its cached status (of another HEAD) goes with it
// until the status job runs. Holding g.mu.
func staleHydrated(st *projectState, slot *wtSlot, l listedWorktree) bool {
	if !st.cached {
		return false
	}
	w := slot.cur.Load()
	return w.Branch != l.Branch || w.Head != l.Head || w.Detached != l.Detached
}

// inspect fills m's git-derived fields and returns the listed worktrees, main first,
// without bare or prunable entries.
func (g *Git) inspect(ctx context.Context, m *projectMeta) ([]listedWorktree, error) {
	out, err := g.runListing(ctx, m.Path, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	all, err := parseWorktreeList(out)
	if err != nil {
		return nil, err
	}
	if len(all) == 0 || all[0].Bare {
		return nil, fmt.Errorf("%s has no main worktree", m.Path)
	}
	listed := make([]listedWorktree, 0, len(all))
	for _, l := range all {
		if l.Prunable || l.Bare {
			continue
		}
		if real, err := filepath.EvalSymlinks(l.Path); err == nil {
			l.Path = real
		}
		listed = append(listed, l)
	}

	g.inspectRepoMeta(ctx, m, listed[0].Branch)
	return listed, nil
}

// inspectRepoMeta populates m.Remotes, m.OriginURL, m.GitHubSlug, and m.DefaultBranch,
// using direct .git/config + ref reading when available and falling back to git on any
// edge case or custom Runner.
func (g *Git) inspectRepoMeta(ctx context.Context, m *projectMeta, mainBranch string) {
	if g.directMeta != nil {
		if res := g.directMeta.readRepoMeta(m.Path, mainBranch); res.remotesOK {
			m.Remotes = res.remotes
			m.OriginURL = res.originURL
			m.GitHubSlug = ParseGitHubSlug(m.OriginURL)
			if res.branchOK {
				m.DefaultBranch = res.defaultBranch
				return
			}
			m.DefaultBranch = g.defaultBranchFromGit(ctx, m.Path, mainBranch, slices.Contains(m.Remotes, "origin"))
			return
		}
	}

	// One `git remote` per reconcile; origin's URL is read only when origin exists. A
	// failed listing keeps the previous remotes rather than reporting a local-only project.
	listedRemotes := true
	if out, err := g.runner.Run(ctx, m.Path, "remote"); err == nil {
		m.Remotes = parseRemotes(out)
	} else {
		listedRemotes = false
		if ctx.Err() == nil {
			g.log.Warn("listing remotes failed", "project", m.ID, "err", err)
		}
	}
	m.OriginURL = ""
	if !listedRemotes || slices.Contains(m.Remotes, "origin") {
		if out, err := g.runner.Run(ctx, m.Path, "remote", "get-url", "origin"); err == nil {
			m.OriginURL = string(trimNL(out))
		}
	}
	m.GitHubSlug = ParseGitHubSlug(m.OriginURL)
	hasOrigin := !listedRemotes || slices.Contains(m.Remotes, "origin")
	m.DefaultBranch = g.defaultBranch(ctx, m.Path, mainBranch, hasOrigin)
}

// defaultBranch is origin/HEAD's target with an origin remote, else (no origin) the
// branch HEAD of the main worktree dir names; then main or master if they exist
// locally, else the main worktree's branch, else "main".
func (g *Git) defaultBranch(ctx context.Context, dir, mainBranch string, hasOrigin bool) string {
	if g.directMeta != nil {
		if b, ok := g.directMeta.readDefaultBranch(dir, mainBranch, hasOrigin); ok {
			return b
		}
	}
	return g.defaultBranchFromGit(ctx, dir, mainBranch, hasOrigin)
}

func (g *Git) defaultBranchFromGit(ctx context.Context, dir, mainBranch string, hasOrigin bool) string {
	if hasOrigin {
		if out, err := g.runner.Run(ctx, dir, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"); err == nil {
			if b := parseOriginHead(out); b != "" {
				return b
			}
		}
	} else if out, err := g.runner.Run(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		// A repository without origin has no remote default: the main checkout's
		// branch is the one new worktrees branch from (an unborn one included).
		if b := string(trimNL(out)); b != "" {
			return b
		}
	}
	for _, b := range []string{"main", "master"} {
		if g.refExists(ctx, dir, "refs/heads/"+b) || g.refExists(ctx, dir, "refs/remotes/origin/"+b) {
			return b
		}
	}
	return cmp.Or(mainBranch, "main")
}

func trimNL(b []byte) []byte {
	for len(b) > 0 && (b[len(b)-1] == '\n' || b[len(b)-1] == '\r') {
		b = b[:len(b)-1]
	}
	return b
}

// status refreshes one worktree slot and publishes WorktreeUpdated if anything other
// than RefreshedAt changed.
func (g *Git) status(ctx context.Context, projectID, path string) {
	st := g.project(projectID)
	slot := g.slot(projectID, path)
	if st == nil || slot == nil || !st.meta.Load().Git {
		return // a project without git keeps its zero status
	}
	slot.mu.Lock() // jobBaseCounts stores nothing in the slot meanwhile
	defer slot.mu.Unlock()
	prev := *slot.cur.Load()
	next := prev
	now := g.now()
	g.mu.RLock()
	gitDir := slot.gitDir
	g.mu.RUnlock()

	// Snapshot .git/index right before `git status` runs so any concurrent modification
	// invalidates the stamp instead of hiding a race.
	var preStamp statusDiskStamp
	if gitDir != "" {
		preStamp.index = statStamp(filepath.Join(gitDir, "index"))
	}

	out, err := g.runner.Run(ctx, path, statusArgs...)
	// What this run shows is as read now: a look from here on asks for another (look.go).
	g.sched.markRead(jobKey{kind: jobStatus, projectID: projectID, path: path})
	var info statusInfo
	if err == nil {
		info, err = parseStatusV2(out)
	}
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		next.Status.Error = err.Error()
		next.Status.RefreshedAt = now
		g.log.Debug("status failed", "project", projectID, "path", path, "err", err)
	} else {
		next.counts, next.countsAt = statusLive, now
		next.Branch, next.Head, next.Detached = info.Branch, info.Head, info.Detached
		op := readOperation(gitDir) // marker files only, no git command
		next.Status = Status{
			Upstream: info.Upstream, Ahead: info.Ahead, Behind: info.Behind, upstreamGone: info.UpstreamGone,
			Staged: info.Staged, Modified: info.Modified, Untracked: info.Untracked,
			Conflicted: info.Conflicted,
			Dirty:      info.Staged+info.Modified+info.Untracked+info.Conflicted > 0,
			Operation:  op.Op, OperationStep: op.Step, OperationTotal: op.Total, OperationBranch: op.Branch,
			RefreshedAt: now,
		}
		// Main is never a leftover or cleanup candidate; non-main worktrees evaluate
		// mergedByContent (memoized per (head, base)) so Landed() stays accurate for
		// both dirty and unmanaged worktrees.
		checkMerged := !next.IsMain
		if c, ok, reused := g.baseCounts(ctx, st, slot, path, info.Head, checkMerged); ok {
			next.Status.BaseRef, next.Status.BaseAhead, next.Status.BaseBehind = c.ref, c.ahead, c.behind
			next.Status.BaseMerged = c.merged
			if reused {
				g.log.Debug("base counts reused", "project", projectID, "path", path,
					"head", shortSHA(c.head), "base", shortSHA(c.sha))
			}
		}
	}

	if g.slot(projectID, path) != slot {
		return // removed while we ran
	}
	if err == nil {
		slot.seen.Store(&statusSeen{sum: sha256.Sum256(out), entries: info.Entries})
		slot.entries.Store(&info.Entries) // a failed refresh keeps the last list, like Status
		if gitDir != "" {
			s := preStamp
			slot.statusStamp.Store(&s)
		} else {
			slot.statusStamp.Store(nil)
		}
	}
	slot.cur.Store(&next)
	var files []bus.Event
	if err == nil {
		// With whatever this publishes below. An edit can leave every count as it was.
		files = append(files, bus.Of(CheckoutChanged{ProjectID: projectID, Path: path}))
	}
	changed := next.Branch != prev.Branch || next.Head != prev.Head || next.Detached != prev.Detached ||
		!next.Status.equalPublished(prev.Status)
	if !changed {
		// Nothing but RefreshedAt moved. The snapshot is rebuilt for the first refresh
		// (unset RefreshedAt means "status not known yet") and, for the main worktree
		// only (the Projects page's freshness reads only the main worktree's
		// RefreshedAt), once the published RefreshedAt is older than republishAfter.
		// Linked worktrees never emit periodic unchanged WorktreeUpdated wakeups.
		if prev.Status.RefreshedAt.IsZero() {
			g.commitGitStatus(projectID, path, nil, files...) // no Event: only the counts' source changed
			if err == nil {
				g.snapCache.markDirty(projectID)
			}
		} else if next.IsMain && g.publishedBefore(projectID, path, now.Add(-republishAfter)) {
			g.commitGitStatus(projectID, path, func(s *Snapshot) []Event {
				if w, ok := s.Worktree(projectID, path); ok {
					return []Event{WorktreeUpdated{Worktree: w}}
				}
				return nil
			}, files...)
			if err == nil {
				g.snapCache.markDirty(projectID)
			}
		} else if next.Status.upstreamGone != prev.Status.upstreamGone {
			g.commitGitStatus(projectID, path, nil, files...) // no Event: its readers are not sent upstreamGone
			g.snapCache.markDirty(projectID)
		} else {
			bus.Commit(g.bus, nil, files...)
		}
		return
	}
	g.log.Debug("worktree status changed", "project", projectID, "path", path, "head", shortSHA(next.Head),
		"staged", next.Status.Staged, "modified", next.Status.Modified, "untracked", next.Status.Untracked)
	g.commitGitStatus(projectID, path, func(s *Snapshot) []Event {
		if w, ok := s.Worktree(projectID, path); ok {
			return []Event{WorktreeUpdated{Worktree: w}}
		}
		return nil
	}, files...)
	if err == nil {
		g.snapCache.markDirty(projectID)
	}
}

// republishAfter is how stale the main worktree's published RefreshedAt may get while
// its status does not change: an unchanged refresh past it republishes the main
// worktree so the project page's freshness stays current while linked worktrees never
// emit periodic unchanged wakeups.
const republishAfter = time.Minute

// publishedBefore reports whether the snapshot's RefreshedAt for the worktree is
// before t (false when the worktree is not in the snapshot).
func (g *Git) publishedBefore(projectID, path string, t time.Time) bool {
	w, ok := g.snap.Load().Worktree(projectID, path)
	return ok && w.Status.RefreshedAt.Before(t)
}

// --- loops -----------------------------------------------------------------------

// firstFetchDelay is when the first fetch round runs after Start (or the live fetch
// interval, if shorter), once the initial reconcile has learned each project's origin.
const firstFetchDelay = 10 * time.Second

// fetch fetches one project; fetchAsync (fetchpool.go) runs it for the fetch tier loop,
// at most fetchConcurrency at once and never two for one project. ctx carries its place
// among those, which it gives up while another fetch or pull runs in the repository. It
// gives way to whoever would have to wait for it, and is then tried again an interval later:
// on a network that does not answer it takes fetchTimeout to fail.
func (g *Git) fetch(ctx context.Context, id string) error {
	st := g.project(id)
	if st == nil {
		return nil
	}
	m := st.meta.Load()
	if m.OriginURL == "" || m.Error != "" {
		return nil
	}
	err := g.repos.DoBackground(ctx, m.Path, repolock.RemoteRefs, func(ctx context.Context) error {
		ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
		defer cancel()
		_, err := g.runner.Run(ctx, m.Path, "fetch", "--prune", "--quiet")
		return err
	})
	if err != nil {
		if ctx.Err() == nil {
			level := slog.LevelWarn
			if errors.Is(err, repolock.ErrGaveWay) {
				level = slog.LevelDebug
			}
			g.log.Log(ctx, level, "fetch failed", "project", id, "path", m.Path, "err", err)
			// While running[id] was set, FSEvents jobBase notifications (e.g. an external
			// push) were suppressed; run a low-priority jobBase so none are lost.
			g.sched.requestPrio(jobKey{kind: jobBase, projectID: id}, prioLow)
		}
		return err
	}
	// Record fetch completion before afterFetch so FSEvents from our own FETCH_HEAD /
	// remote-ref writes coalesce with afterFetch instead of triggering a second round.
	g.fetches.markFetched(id, time.Now())
	g.afterFetch(ctx, id)
	return nil
}
