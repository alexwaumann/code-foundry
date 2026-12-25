package gh

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/slowread"
)

// Options configures a Store. Zero durations and counts take the Default* values.
type Options struct {
	DB DB
	// Runner talks to GitHub. Defaults to an HTTPRunner whose token comes from gh on
	// $PATH (or Homebrew).
	Runner Runner
	// Bus receives the store's events (gh.go, activity.go). Optional.
	Bus *bus.Bus
	Log *slog.Logger
	// LocalGit serves pull request diffs and commit files from local git clones when the
	// required objects are present locally, avoiding GitHub REST calls. Optional.
	LocalGit LocalGitProvider

	MinGap time.Duration
	// UserGap replaces MinGap for a read someone is waiting for, while the allowance
	// lasts (gapAllowance). Zero takes a quarter of MinGap; it is never above MinGap.
	UserGap time.Duration
	// PollInterval is the default for Config().PollInterval.
	PollInterval time.Duration
	// HotPollInterval is how often foreground fast-polling checks hot open pull
	// requests (hot_poll.go). Zero takes DefaultHotPollInterval; negative disables.
	HotPollInterval time.Duration
	// IdleInterval is the poll cadence while dashboards are off and nothing is tracked
	// or watched.
	IdleInterval     time.Duration
	AuthRetry        time.Duration
	NetworkBackoff   time.Duration
	SecondaryBackoff time.Duration
	MaxBackoff       time.Duration
	DetailTTL        time.Duration
	MinRemaining     int
	// MaxPages caps the pages of checks (100 each) fetched for one commit.
	MaxPages int
	// DetailBatch is how many open pull requests one detail request carries.
	DetailBatch int

	// StatsInterval is how often the current month's stats ride along with the poll.
	// Negative disables the stats.
	StatsInterval time.Duration
	// HistoryInterval is how often the closed months' stats are refetched (sooner when
	// some are missing).
	HistoryInterval time.Duration
	// BranchWatch is how long a branch stays in the poll after BranchPullRequests
	// asked for it.
	BranchWatch time.Duration
	// ProjectsWatch is how long PollProjects stays active in the poll after
	// WatchProjects declared interest (Pull Requests page mounted).
	ProjectsWatch time.Duration
	// SearchAs replaces @me in the viewer searches and stats with this login (and the
	// branch filter with it). A development aid for capturing populated dashboards
	// from an account that has no pull requests; empty in normal use.
	SearchAs string

	// Config returns the user settings the poll follows. It is read before every poll,
	// so changes apply from the next one. Nil means PollInterval with dashboards on.
	Config func() Config
	// Presence reports whether a GUI is connected and visible; each poll derives the
	// interval to the next one from it (nextInterval). The daemon reports changes with
	// PresenceChanged. Nil means PresenceForeground: the configured interval always.
	Presence func() Presence

	// Now and Rand are injectable for tests.
	Now  func() time.Time
	Rand func() float64

	// wake overrides the sleep/wake monitor in tests (sleepwake.go).
	wake *wakeConfig
	// disableReadLane disables the extra read-only concurrency lane in tests and
	// before/after benchmarks (read_lane.go).
	disableReadLane bool
}

// Config is the user-tunable part of the poll (github.* settings).
type Config struct {
	// PollInterval is the time between the end of one poll and the start of the next.
	// Zero takes Options.PollInterval.
	PollInterval time.Duration
	// Dashboards includes the viewer's pull request searches in the poll.
	Dashboards bool
}

func (o *Options) setDefaults() {
	def := func(d *time.Duration, v time.Duration) {
		if *d <= 0 {
			*d = v
		}
	}
	def(&o.MinGap, DefaultMinGap)
	def(&o.UserGap, o.MinGap/userGapDivisor)
	o.UserGap = min(o.UserGap, o.MinGap)
	def(&o.PollInterval, DefaultPollInterval)
	if o.HotPollInterval == 0 {
		o.HotPollInterval = DefaultHotPollInterval
	}
	def(&o.IdleInterval, DefaultIdleInterval)
	def(&o.AuthRetry, DefaultAuthRetry)
	def(&o.NetworkBackoff, DefaultNetworkBackoff)
	def(&o.SecondaryBackoff, DefaultSecondaryBackoff)
	def(&o.MaxBackoff, DefaultMaxBackoff)
	def(&o.DetailTTL, DefaultDetailTTL)
	o.MinRemaining = cmp.Or(o.MinRemaining, DefaultMinRemaining)
	o.MaxPages = cmp.Or(o.MaxPages, DefaultMaxPages)
	o.DetailBatch = cmp.Or(o.DetailBatch, DefaultDetailBatch)
	def(&o.BranchWatch, DefaultBranchWatch)
	def(&o.ProjectsWatch, DefaultProjectsWatch)
	if o.StatsInterval == 0 {
		o.StatsInterval = DefaultStatsInterval
	}
	def(&o.HistoryInterval, DefaultHistoryInterval)
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Runner == nil {
		o.Runner = NewHTTPRunner(HTTPOptions{Log: o.Log})
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Rand == nil {
		o.Rand = rand.Float64
	}
}

// Store is the GitHub store. Create with New, then call Run in its own goroutine.
type Store struct {
	opts  Options
	log   *slog.Logger
	cache cache

	snapMu sync.Mutex // serializes snapshot writers
	snap   atomic.Pointer[Snapshot]

	mu                   sync.Mutex
	tracked              map[string]bool
	watches              branchWatches
	projectsWatchedUntil time.Time                  // WatchProjects lease expiry (poll_projects.go)
	prWatches            map[PullRequestRef]prWatch // WatchPullRequests (pr_watch.go)
	followed             map[fullKey]time.Time      // last PullRequestSummary or PullRequestChecks (pr_follow.go)
	followRounds         int                        // polls that it takes to ask for each of them (followedIDs)
	pollNext             time.Time
	pollAgain            bool // a poll was asked for while one was running
	pushAgain            bool // a push asked for a poll since the last plan (push_poll.go)
	pollFailures         int
	lastPoll             time.Time // when the last poll ended (or the cached poll's time after New)
	hotNext              time.Time // next foreground hot-PR fast poll (hot_poll.go)
	hotFailures          int
	statsNext            time.Time
	statsAsked           bool // stats were asked for since the last plan (askStatsLocked)
	statsFailures        int
	authBad              bool
	authNext             time.Time
	authFailures         int
	pauseUntil           time.Time
	pauseErr             error
	offline              bool // the Mac is offline: what goes on by itself waits (offline.go)
	globalFailures       int
	lastResetAt          time.Time // rateLimit.resetAt of the last successful response
	queue                []*job
	stopped              error           // why Run ended; nothing queues after it
	lastEnd              time.Time       // when the previous request finished (primary or read lane)
	lastStart            time.Time       // when the previous request started (for tokenless MinGap pacing)
	allowance            gapAllowance    // short gaps / read-lane requests left (yield.go, read_lane.go)
	primaryInFlightRead  bool            // primary worker is blocked inside a read-only request (read_lane.go)
	primaryWriting       bool            // primary worker is waiting to run or running a write job (read_lane.go)
	readLaneBusy         bool            // read-lane goroutine is executing a job (read_lane.go)
	readLaneDone         chan struct{}   // closed when readLaneBusy becomes false (read_lane.go)
	inflight             map[string]*job // active user-waited read jobs by key (read_lane.go)

	records   records       // what is known of each pull request (pr_record.go)
	branches  branchStates  // per-branch results (activity.go)
	prDetails detailCache   // in-memory PullRequestDetail cache (pr_cache.go)
	full      fullCache     // pull request detail panel cache (pr_detail.go)
	checks    checksCache   // the check runs of each pull request's head, whoever read them (pr_check_rows.go)
	hot       hotPRs        // foreground hot-PR fast-poll leases (hot_poll.go)
	reviewers reviewerCache // repo assignable users and PR review requests (reviewer_search.go)
	owners    ownersCache   // publish owners (owners.go)
	prFiles   prFilesCache  // pull request diffs and files (pr_files.go)
	// polledLists are the lists that the snapshot shows as the last poll left them
	// (pr_lists.go), marks what this store moved between them since (pr_merged_overlay.go).
	// Both are guarded by snapMu.
	polledLists polledLists
	marks       listMarks

	// Worker goroutine only.
	scheduled   bool            // running the poll or the auth check: waiting jobs go first (yield.go)
	forUser     bool            // running a job someone waits for: its reads may use the allowance
	ahead       int             // jobs run ahead of due scheduled work since its last request (yield.go)
	searchFirst map[string]int  // per-section search size after 502/504 shrinking
	splitPoll   map[string]bool // documents (queryPoll, queryPollProjects) going out one search per request (poll_split.go)
	detailBatch int             // open PRs per detail request after 502/504 shrinking
	appearing   map[string]bool // PR ids whose appearance waits for their detail (pr_changes.go)
	failingKey  map[string]string
	searchAsID  string // node id of Options.SearchAs
	cycle       cycleStats

	wake        chan struct{}
	readWake    chan struct{}
	reqSeq      atomic.Uint64
	sleepDet    *sleepDetector
	warmCtx     context.Context
	warmCancel  context.CancelFunc
	warmClosing bool
	warmWG      sync.WaitGroup
}

var _ Service = (*Store)(nil)

type jobKind int

const (
	jobPoll jobKind = iota
	jobAuth
	jobHotPoll
	jobPullRequest
	// jobFunc runs job.run; job.id identifies it for coalescing (pr_detail.go).
	jobFunc
)

type job struct {
	kind   jobKind
	slug   string
	number int
	// id and run: jobFunc only.
	id  string
	run func(context.Context) (any, error)
	// background: nobody waits for the result, so every job someone waits for goes first.
	background bool
	// read: a read, which leaves the queue when the last one waiting gives up (abandon).
	read bool
	// promised: a client was told this fetch is coming (submitBackground), so it runs
	// whoever gives up.
	promised bool
	// noDedup: always issue a fresh request rather than joining an in-flight read
	// (LookupPullRequest's "ask GitHub now" contract).
	noDedup bool
	waiters []chan jobResult
	// turn, if anyone asked for it (turnLocked), is closed when the job leaves the queue to run.
	turn chan struct{}
}

func (j *job) key() string {
	if j.kind == jobFunc {
		return fmt.Sprintf("%d|%s", j.kind, j.id)
	}
	return fmt.Sprintf("%d|%s|%d", j.kind, j.slug, j.number)
}

type jobResult struct {
	detail PullRequestDetail
	value  any // jobFunc
	err    error
}

// New loads the cache and returns a store. Run starts polling.
func New(ctx context.Context, opts Options) (*Store, error) {
	if opts.DB == nil {
		return nil, errors.New("gh: Options.DB is required")
	}
	opts.setDefaults()
	warmCtx, warmCancel := context.WithCancel(context.Background())
	s := &Store{
		opts:        opts,
		log:         opts.Log,
		cache:       cache{db: opts.DB},
		tracked:     map[string]bool{},
		watches:     branchWatches{},
		prWatches:   map[PullRequestRef]prWatch{},
		followed:    map[fullKey]time.Time{},
		inflight:    map[string]*job{},
		branches:    branchStates{m: map[branchKey]BranchPullRequests{}},
		searchFirst: map[string]int{},
		splitPoll:   map[string]bool{},
		detailBatch: opts.DetailBatch,
		marks:       listMarks{},
		appearing:   map[string]bool{},
		failingKey:  map[string]string{},
		wake:        make(chan struct{}, 1),
		readWake:    make(chan struct{}, 1),
		warmCtx:     warmCtx,
		warmCancel:  warmCancel,
	}
	s.full.records, s.prDetails.records = &s.records, &s.records
	s.full.rows, s.prDetails.rows = &s.checks, &s.checks
	s.records.reqSeq, s.records.now = &s.reqSeq, opts.Now
	s.records.canonical = func(slug string) string { return s.Snapshot().Repos[slug].CanonicalSlug }
	s.initWakeDetector()
	now := opts.Now()
	if err := s.cache.prune(ctx, now); err != nil {
		s.log.Warn("gh cache prune failed", "err", err)
	}
	snap, err := s.cache.loadSnapshot(ctx)
	if err != nil {
		return nil, err
	}
	s.loadActivity(ctx, snap)
	s.loadOwners(ctx)
	s.snap.Store(snap)
	for _, l := range dashboardLists(snap.Dashboard) {
		s.recordRows("", l, snap.Dashboard.FetchedAt)
	}
	s.recordRows("", snap.Projects.Open.PullRequests, snap.Projects.FetchedAt)
	s.recordRows("", snap.Projects.Merged.PullRequests, snap.Projects.FetchedAt)
	s.polledLists = polledLists{dashboard: snap.Dashboard, projects: snap.Projects, elsewhere: map[string]bool{}}
	if snap.Dashboard.ReviewedElsewhere > 0 {
		for _, p := range snap.Dashboard.ReviewRequested {
			s.polledLists.elsewhere[p.ID] = p.reviewedBy(s.viewerLogin())
		}
	}
	_, _ = s.updateLists(noSearch, func(*Snapshot, viewpoint) {})
	// A recent poll in the cache (with the viewer's id, which stats need) waits out its
	// interval, so restarts do not poll in a burst.
	s.pollNext = now
	s.lastPoll = snap.Poll.FetchedAt
	if v := snap.Viewer.Viewer; v != nil && v.ID != "" && !snap.Poll.FetchedAt.IsZero() {
		s.pollNext = laterOf(now, snap.Poll.FetchedAt.Add(s.config().PollInterval))
	}
	for slug, r := range snap.Repos {
		s.failingKey[slug] = failingKeyOf(r.Activity.DefaultBranch)
	}
	s.log.Info("gh store loaded cache", "repos", len(snap.Repos), "viewer", snap.Viewer.Viewer != nil,
		"first_poll_in", s.pollNext.Sub(now).Round(time.Second).String())
	return s, nil
}

// config returns the current Config with defaults applied.
func (s *Store) config() Config {
	c := Config{PollInterval: s.opts.PollInterval, Dashboards: true}
	if s.opts.Config != nil {
		c = s.opts.Config()
	}
	if c.PollInterval <= 0 {
		c.PollInterval = s.opts.PollInterval
	}
	return c
}

// pollDebounce lets a burst of Track/BranchPullRequests calls (daemon start, a client
// opening several views) share one poll.
const pollDebounce = 500 * time.Millisecond

// pollSoonLocked moves the next poll to within pollDebounce. A poll that is running
// now (it may have planned without the caller's change) is followed by another one.
// Called with s.mu held.
func (s *Store) pollSoonLocked(now time.Time) {
	s.pollAgain = true
	if at := now.Add(pollDebounce); s.pollNext.After(at) {
		s.pollNext = at
	}
}

// schedulePollLocked sets the next poll after one finished: at next, or right away if
// a poll was asked for meanwhile, or pushPollGap from now if a push asked for one
// meanwhile (push_poll.go). Called with s.mu held.
func (s *Store) schedulePollLocked(now, next time.Time) {
	if s.pushAgain {
		next = earlierOf(next, now.Add(pushPollGap))
	}
	if s.pollAgain && next.After(now) {
		next = now
	}
	s.pollAgain, s.pushAgain = false, false
	s.pollNext = next
}

// Snapshot implements Service.
func (s *Store) Snapshot() *Snapshot { return s.snap.Load() }

// Track implements Service. A repository without cached default-branch CI makes the
// next poll come soon; otherwise it joins the regular cadence.
func (s *Store) Track(slug string) error {
	key, err := NormalizeSlug(slug)
	if err != nil {
		return err
	}
	now := s.opts.Now()
	s.mu.Lock()
	if s.tracked[key] {
		s.mu.Unlock()
		return nil
	}
	s.tracked[key] = true
	a := s.Snapshot().Repos[key].Activity
	if a.DefaultBranch.FetchedAt.IsZero() {
		s.pollSoonLocked(now)
	}
	if a.Stats.FetchedAt.IsZero() {
		// The next poll brings its stats (and refreshes the others).
		s.askStatsLocked()
	}
	s.mu.Unlock()
	s.setTracked(key, true)
	s.nudge()
	s.log.Info("gh tracking repo", "slug", key)
	return nil
}

// Untrack implements Service.
func (s *Store) Untrack(slug string) error {
	key, err := NormalizeSlug(slug)
	if err != nil {
		return err
	}
	s.mu.Lock()
	ok := s.tracked[key]
	delete(s.tracked, key)
	s.mu.Unlock()
	if !ok {
		return nil
	}
	s.setTracked(key, false)
	s.log.Info("gh untracked repo", "slug", key)
	return nil
}

// setTracked records a repository's tracked flag and announces it: GetRepoActivity
// reports it and GetDashboard filters by it.
func (s *Store) setTracked(slug string, tracked bool) {
	r := s.updateRepo(slug, func(r *RepoState) { r.Tracked = tracked })
	s.publish(bus.Of(RepoActivityUpdated{Slug: slug, FetchedAt: r.Activity.DefaultBranch.FetchedAt}), s.dashboardUpdated())
}

// Refresh implements Service.
func (s *Store) Refresh(ctx context.Context, slug string) error {
	if slug == "" {
		s.mu.Lock()
		s.pollAgain = true
		s.pollNext = s.opts.Now()
		s.authNext = s.pollNext // while gh is not authenticated: check now
		s.mu.Unlock()
		s.nudge()
		return nil
	}
	if _, err := NormalizeSlug(slug); err != nil {
		return err
	}
	return s.submit(ctx, &job{kind: jobPoll, read: true}).err
}

// PullRequest implements Service.
func (s *Store) PullRequest(ctx context.Context, slug string, number int) (PullRequestDetail, error) {
	key, err := NormalizeSlug(slug)
	if err != nil {
		return PullRequestDetail{}, err
	}
	if number <= 0 {
		return PullRequestDetail{}, fmt.Errorf("%w: pull request number %d", ErrInvalidArgument, number)
	}
	k := fullKey{key, number}
	now := s.opts.Now()
	cached, current, ok := s.cachedPullRequestDetail(k)
	if ok && now.Sub(cached.FetchedAt) < s.opts.DetailTTL && current {
		return cached, nil
	}
	if !ok {
		row, found, err := s.cache.loadDetail(ctx, key, number)
		if err != nil {
			s.log.Warn("gh cache read failed", "err", err)
		}
		if found {
			o, current := s.prDetails.adopt(k, row)
			s.show(fullKey{}, o)
			cached, ok = row, true
			cached.PullRequest = o.pr
			if now.Sub(cached.FetchedAt) < s.opts.DetailTTL && current {
				return cached, nil
			}
		}
	}
	res := s.submit(ctx, &job{kind: jobPullRequest, slug: key, number: number, read: true})
	if res.err == nil {
		// GitHub may have answered before what a poll has told since, also when this call
		// joined a fetch already under way. Nothing tells the caller later, so ask again now.
		if _, st, _ := s.prDetails.get(k); st.stale || st.checksStale {
			if again := s.submit(ctx, &job{kind: jobPullRequest, slug: key, number: number, read: true}); again.err == nil {
				res = again
			}
		}
	}
	if res.err != nil {
		if ok && ctx.Err() == nil {
			// What another request read meanwhile stands.
			if now, _, held := s.cachedPullRequestDetail(k); held {
				cached = now
			}
			cached.LastError = res.err.Error()
			return cached, nil
		}
		return PullRequestDetail{}, res.err
	}
	return res.detail, nil
}

// cachedPullRequestDetail returns k's best in-memory PullRequestDetail, from prDetails or a
// current s.full entry, without touching SQLite. current: nothing moved since it was
// fetched.
func (s *Store) cachedPullRequestDetail(k fullKey) (d PullRequestDetail, current, ok bool) {
	d, st, ok := s.prDetails.get(k)
	if e, hasFull := s.full.entry(k); hasFull && !e.stale && !e.checksStale && !e.d.ChecksTruncated && e.d.LastError == "" &&
		(!ok || e.d.FetchedAt.After(d.FetchedAt)) {
		return clonePullRequestDetail(PullRequestDetail{
			PullRequest: e.d.PullRequest,
			Checks:      e.d.Checks,
			FetchedAt:   e.d.FetchedAt,
		}), true, true
	}
	return d, !st.stale && !st.checksStale, ok
}

// submit queues an on-demand job (coalescing with an identical queued one) and waits
// for its result. While the store is paused for rate limiting or network failure it
// fails fast instead of queueing behind the pause. A caller that goes away gives up its
// place (abandon); a job already running finishes.
func (s *Store) submit(ctx context.Context, j *job) jobResult {
	s.checkWakeSkew()
	ch := make(chan jobResult, 1)
	s.mu.Lock()
	if err := cmpErr(ctx.Err(), s.stopped, s.pausedLocked()); err != nil {
		s.mu.Unlock()
		return jobResult{err: err}
	}
	joinedInflight := s.enqueueLocked(j, ch)
	var turn <-chan struct{}
	if !joinedInflight {
		turn = s.turnLocked(j.key())
	}
	s.mu.Unlock()
	if !joinedInflight {
		s.nudge()
		if j.read && j.kind != jobPoll && j.kind != jobAuth && j.kind != jobHotPoll {
			s.nudgeReadLane()
		}
	}
	slowread.OnNetwork(ctx)
	if turn != nil {
		// Others' requests go first, one at a time: that is not the caller's to pay for.
		begin := slowread.InLine(ctx)
		defer begin()
		select {
		case <-turn:
			begin()
		case r := <-ch:
			return r
		case <-ctx.Done():
		}
	}
	select {
	case r := <-ch:
		return r
	case <-ctx.Done():
		s.abandon(j, ch)
		if !j.read {
			// It keeps its place (abandon), and the caller is told so.
			return jobResult{err: detached.Left(ctx, "The change on GitHub", "pr.get or pr.list")}
		}
		return jobResult{err: ctx.Err()}
	}
}

// turnLocked is closed once the queued job with that key runs; nil when none is queued. Called
// with s.mu held.
func (s *Store) turnLocked(key string) <-chan struct{} {
	i := slices.IndexFunc(s.queue, func(q *job) bool { return q.key() == key })
	if i < 0 {
		return nil
	}
	q := s.queue[i]
	if q.turn == nil {
		q.turn = make(chan struct{})
	}
	return q.turn
}

// abandon takes ch off j's queued or in-flight job. A queued read with nobody left
// waiting leaves the queue, so a client that moved on does not hold up the one it moved to.
// A refresh a client was promised still runs, behind the jobs someone waits for. A write
// still runs and keeps its place: writes go out in the order they were asked for, or a
// later one could be undone by an earlier one. A job already claimed finishes; removing ch
// from an in-flight job's waiters only drops this caller's delivery channel.
func (s *Store) abandon(j *job, ch chan jobResult) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := j.key()
	i := slices.IndexFunc(s.queue, func(q *job) bool { return q.key() == key })
	if i < 0 {
		if active, ok := s.inflight[key]; ok {
			active.waiters = slices.DeleteFunc(active.waiters, func(w chan jobResult) bool { return w == ch })
		}
		return
	}
	q := s.queue[i]
	n := len(q.waiters)
	q.waiters = slices.DeleteFunc(q.waiters, func(w chan jobResult) bool { return w == ch })
	if len(q.waiters) == n || len(q.waiters) > 0 {
		return // a later job of the same key, or someone else still waits
	}
	switch {
	case q.promised:
		q.background = true
		s.queue = slices.Delete(s.queue, i, i+1)
		s.insertLocked(q)
	case q.read:
		s.queue = slices.Delete(s.queue, i, i+1)
	}
}

// submitBackground queues j with nobody waiting for it, behind every job someone waits
// for, coalescing with an identical queued job. While the store is paused it queues
// nothing and returns the pause's error.
func (s *Store) submitBackground(j *job) error {
	s.checkWakeSkew()
	j.background, j.promised = true, true
	s.mu.Lock()
	err := cmpErr(s.stopped, s.pausedLocked())
	if err == nil {
		s.enqueueLocked(j, nil)
	}
	s.mu.Unlock()
	if err == nil {
		s.nudge()
	}
	return err
}

// pausedLocked is the error of a rate-limit or network pause in force; nil without one.
// Called with s.mu held.
func (s *Store) pausedLocked() error {
	if s.opts.Now().Before(s.pauseUntil) {
		return fmt.Errorf("paused until %s: %w", s.pauseUntil.Format(time.TimeOnly), s.pauseErr)
	}
	return nil
}

// enqueueLocked queues j for ch (nil: nobody waits), or joins an identical in-flight
// user-waited read or queued job, which then counts as waited for. Returns true when ch
// joined an already-in-flight job. A background job joining a queued one passes on what
// it promised: that job now runs whoever gives up, and as j would have (a refresh
// announces its end). Called with s.mu held.
func (s *Store) enqueueLocked(j *job, ch chan jobResult) bool {
	key := j.key()
	if ch != nil && j.dedupInflight() {
		if active, ok := s.inflight[key]; ok && !active.background {
			active.waiters = append(active.waiters, ch)
			return true
		}
	}
	i := slices.IndexFunc(s.queue, func(q *job) bool { return q.key() == key })
	if i >= 0 {
		q := s.queue[i]
		if ch == nil {
			q.promised = true // a client was told a fetch is coming: it runs now, whoever gives up
			if j.run != nil {
				q.run = j.run // and it says how it ended, as j would have
			}
			return false
		}
		q.waiters = append(q.waiters, ch)
		if q.background {
			q.background = false
			s.queue = slices.Delete(s.queue, i, i+1)
			s.insertLocked(q)
		}
		return false
	}
	if ch != nil {
		j.waiters = append(j.waiters, ch)
	}
	s.insertLocked(j)
	return false
}

// insertLocked puts j at the end of its class: jobs someone waits for, then background
// ones. Called with s.mu held.
func (s *Store) insertLocked(j *job) {
	at := len(s.queue)
	if !j.background {
		if i := slices.IndexFunc(s.queue, func(q *job) bool { return q.background }); i >= 0 {
			at = i
		}
	}
	s.queue = slices.Insert(s.queue, at, j)
}

func (s *Store) nudge() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Run is the paced worker loop that executes all GitHub GraphQL/REST jobs (aside from
// best-effort connection pre-warming in keepwarm.go). It returns nil when ctx is cancelled,
// closing any runnerCloser (HTTPRunner) and draining in-flight warm-ups before returning.
func (s *Store) Run(ctx context.Context) error {
	s.log.Info("gh poller started",
		"min_gap", s.opts.MinGap.String(), "poll_interval", s.config().PollInterval.String())
	defer s.shutdownRunner()
	var readWG sync.WaitGroup
	if !s.opts.disableReadLane {
		readWG.Add(1)
		go func() {
			defer readWG.Done()
			s.runReadLane(ctx)
		}()
	}
	defer readWG.Wait()
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	wakeTicks, stopWake := s.startWakeMonitor()
	defer stopWake()
	for {
		if ctx.Err() != nil { // a refused request sets no lastEnd, so nothing below would wait
			s.failQueued(ctx.Err())
			return nil
		}
		j, wait := s.next()
		if j != nil && wait <= 0 {
			s.execute(ctx, j)
			continue
		}
		var timerC <-chan time.Time
		if j != nil {
			timer.Reset(wait)
			timerC = timer.C
		}
		select {
		case <-ctx.Done():
			s.failQueued(ctx.Err())
			return nil
		case <-s.wake:
		case <-timerC:
		case <-wakeTicks:
			s.checkWakeTick()
		}
		timer.Stop()
	}
}

// next picks the next job and how long until it may start. When the wait is <= 0 the
// job has been claimed (removed from the queue). On-demand jobs come first, up to
// maxJobsAhead of them while scheduled work is due; then the poll (or only the auth
// check while gh is not authenticated). Nothing starts within its gap of the previous
// request's end, and scheduled work waits out a rate-limit or network pause.
func (s *Store) next() (*job, time.Duration) {
	now := s.opts.Now()
	pres := s.presence()
	hotEligible := s.opts.HotPollInterval > 0 && pres == PresenceForeground && s.hasEligibleHot(now)
	s.mu.Lock()
	defer s.mu.Unlock()
	var sched *job
	var at time.Time
	switch {
	case s.offline:
		// Only what someone waits for runs; the poll and background jobs wait (offline.go).
		if len(s.queue) == 0 || s.queue[0].background {
			return nil, 0
		}
		at = now.Add(time.Hour)
	case s.authBad:
		sched, at = &job{kind: jobAuth}, laterOf(s.authNext, s.pauseUntil)
	default:
		sched, at = s.nextScheduledLocked(now, pres, hotEligible)
	}
	due := !at.After(now)
	if len(s.queue) > 0 && !(due && s.ahead >= maxJobsAhead) {
		j := s.queue[0]
		user := !j.background && j.kind != jobPoll && j.kind != jobHotPoll
		if wait := s.lastEnd.Add(s.gapLocked(user, now)).Sub(now); wait > 0 {
			return j, wait
		}
		s.queue = s.queue[1:]
		if due {
			s.ahead++
		}
		s.claimedLocked(j)
		return j, 0
	}
	return sched, laterOf(at, s.lastEnd.Add(s.opts.MinGap)).Sub(now)
}

// failQueued ends Run: what is queued fails with err, and so does anything submitted
// after it, which no worker would ever pick up.
func (s *Store) failQueued(err error) {
	s.mu.Lock()
	q := s.queue
	s.queue = nil
	s.stopped = err
	s.mu.Unlock()
	for _, j := range q {
		j.reply(jobResult{err: err})
	}
}

func (j *job) reply(r jobResult) {
	for _, ch := range j.waiters {
		ch <- r // buffered, one send per channel
	}
}

// execute runs j on the worker: from Run, or from a poll that is letting j in
// (letWaitingIn), so it puts back what it found.
func (s *Store) execute(ctx context.Context, j *job) {
	scheduled, forUser := s.scheduled, s.forUser
	defer func() { s.scheduled, s.forUser = scheduled, forUser }()
	s.scheduled = j.kind == jobPoll || j.kind == jobAuth || j.kind == jobHotPoll
	s.forUser = !s.scheduled && !j.background
	if isWriteJob(j) {
		prevWriting := s.enterWrite(ctx)
		if ctx.Err() != nil {
			s.leaveWrite(prevWriting)
			s.finishJob(j, jobResult{err: ctx.Err()})
			return
		}
		defer s.leaveWrite(prevWriting)
	}
	var res jobResult
	switch j.kind {
	case jobPoll:
		res.err = s.poll(ctx)
	case jobAuth:
		s.checkAuth(ctx)
	case jobHotPoll:
		s.hotPoll(ctx)
	case jobPullRequest:
		res.detail, res.err = s.fetchPullRequest(ctx, j.slug, j.number)
	case jobFunc:
		res.value, res.err = j.run(ctx)
	}
	s.finishJob(j, res)
}

// call runs one paced GraphQL request from queries/ and applies its global effects.
func (s *Store) call(ctx context.Context, name string, vars map[string]any) (json.RawMessage, error) {
	data, _, _, err := s.callMeta(ctx, name, vars)
	return data, err
}

// callMeta is call returning the monotonic request sequence and send timestamp.
func (s *Store) callMeta(ctx context.Context, name string, vars map[string]any) (json.RawMessage, uint64, time.Time, error) {
	q, err := query(name)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	return s.callDocMeta(ctx, name, q, vars)
}

// callDoc runs one paced GraphQL document and applies its global effects (auth state,
// rate-limit budget, pauses). It goes through admit first, which may refuse it without
// sending anything. A *PartialError comes back with its data and counts as a success
// globally.
func (s *Store) callDoc(ctx context.Context, name, doc string, vars map[string]any) (json.RawMessage, error) {
	data, _, _, err := s.callDocMeta(ctx, name, doc, vars)
	return data, err
}

// callDocMeta is callDoc returning the monotonic request sequence and send timestamp
// captured right before the request goes out (after admit).
func (s *Store) callDocMeta(ctx context.Context, name, doc string, vars map[string]any) (json.RawMessage, uint64, time.Time, error) {
	read := !isMutation(doc)
	if err := s.admit(ctx, read); err != nil {
		return nil, 0, time.Time{}, err
	}
	onReadLane := isReadLane(ctx)
	seq := s.nextReqSeq()
	start := s.opts.Now()
	if !onReadLane && read {
		s.beginPrimaryRead()
	}
	data, err := s.opts.Runner.GraphQL(ctx, doc, vars)
	end := s.opts.Now()
	if !onReadLane && read {
		s.endPrimaryRead(end)
	} else {
		s.recordLastEnd(end)
	}
	var rl *rateLimitJSON
	if data != nil {
		var env struct {
			RateLimit *rateLimitJSON `json:"rateLimit"`
		}
		if json.Unmarshal(data, &env) == nil {
			rl = env.RateLimit
		}
	}
	attrs := []any{"query", name, "dur", end.Sub(start).Round(time.Millisecond).String(), "bytes", len(data)}
	if onReadLane {
		attrs = append(attrs, "lane", "read")
	}
	if name != queryPoll && name != queryPollStats { // logged by poll.go in summary form
		attrs = append(attrs, "vars", loggedVars(vars))
	}
	if rl != nil {
		attrs = append(attrs, "cost", rl.Cost, "remaining", rl.Remaining)
	}
	if err != nil {
		attrs = append(attrs, "err", err)
	}
	s.log.Debug("gh request", attrs...)
	if !onReadLane {
		s.cycle.requests++
		if name == queryPoll {
			s.cycle.pollDur += end.Sub(start) // a split poll is several requests
		}
		if rl != nil {
			s.cycle.cost += rl.Cost
		}
	}
	global := err
	if isPartial(err) {
		global = nil
	}
	s.noteResult(ctx, global, rl)
	return data, seq, start, err
}

// authBackoffLocked is the wait before the next auth check (s.mu held): AuthRetry
// doubled per failure, capped at maxAuthBackoff (MaxBackoff when lower).
func (s *Store) authBackoffLocked() time.Duration {
	return backoff(s.opts.AuthRetry, max(s.opts.AuthRetry, min(s.opts.MaxBackoff, maxAuthBackoff)), s.authFailures, s.opts.Rand())
}

// noteResult updates global state after a request.
func (s *Store) noteResult(ctx context.Context, err error, rl *rateLimitJSON) {
	if ctx.Err() != nil {
		return
	}
	now := s.opts.Now()
	var rle *RateLimitError
	switch {
	case err == nil:
		s.mu.Lock()
		if s.authBad { // an on-demand request succeeded while polling was paused
			s.pollNext = now
		}
		s.authBad, s.authFailures, s.globalFailures = false, 0, 0
		if rl != nil {
			s.lastResetAt = rl.ResetAt
		}
		if until := budgetPause(rl, s.opts.MinRemaining, now); !until.IsZero() {
			if until.After(s.pauseUntil) {
				s.pauseUntil = until
				s.pauseErr = fmt.Errorf("%w: %d of %d points left, resets at %s",
					ErrRateLimited, rl.Remaining, rl.Limit, rl.ResetAt.Local().Format(time.TimeOnly))
			}
			s.log.Warn("gh rate-limit budget low, pausing", "remaining", rl.Remaining, "until", until)
		}
		s.mu.Unlock()
		if !s.Snapshot().Viewer.Authenticated {
			s.setAuthenticated(true, "")
		}
	case errors.Is(err, ErrNotAuthenticated):
		s.mu.Lock()
		first := !s.authBad
		s.authBad = true
		s.authFailures++
		s.authNext = now.Add(s.authBackoffLocked())
		s.mu.Unlock()
		if first {
			s.log.Warn("gh is not authenticated; polling paused", "err", err)
		}
		s.setAuthenticated(false, err.Error())
	case errors.As(err, &rle):
		s.mu.Lock()
		s.globalFailures++
		until := rateLimitPause(rle, now, s.lastResetAt,
			backoff(s.opts.SecondaryBackoff, s.opts.MaxBackoff, s.globalFailures, s.opts.Rand()))
		if until.After(s.pauseUntil) {
			s.pauseUntil, s.pauseErr = until, err
		}
		s.allowance.exhaust(now)
		s.mu.Unlock()
		s.log.Warn("gh rate limited, pausing", "err", err, "until", until)
	case errors.Is(err, ErrNetwork) && s.isOffline():
		// The Mac is offline: no failure, and no pause for what the user asks (offline.go).
	case errors.Is(err, ErrNetwork):
		s.mu.Lock()
		s.globalFailures++
		until := now.Add(backoff(s.opts.NetworkBackoff, s.opts.MaxBackoff, s.globalFailures, s.opts.Rand()))
		if until.After(s.pauseUntil) {
			s.pauseUntil, s.pauseErr = until, err
		}
		s.mu.Unlock()
		s.log.Warn("gh network error, pausing", "err", err, "until", until)
	}
}
