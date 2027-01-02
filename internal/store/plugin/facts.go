package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// FactSource is what the host knows about threads, projects and pull requests, for
// predicates. The daemon implements it over the thread, project and gh stores, so this
// store imports none of them.
type FactSource interface {
	// Thread describes a thread; false when there is none with id.
	Thread(id string) (ThreadFacts, bool)
	// Project describes a project; false when there is none with id.
	Project(id string) (ProjectFacts, bool)
	// Workspace describes a workspace; false when there is none with id.
	Workspace(id string) (WorkspaceFacts, bool)
	// Checkout is the registered checkout that holds the file at path, its project, and the
	// file's path in it, with symlinks resolved; all are empty when none does.
	Checkout(path string) (projectID, worktreePath, file string)
	// PullRequestChecks returns the checks on a pull request's head commit. It may
	// wait on GitHub (the gh store caches); the plugin store calls it off the hot path.
	PullRequestChecks(ctx context.Context, slug string, number int) (CheckList, error)
}

// CheckList is a pull request's checks as far as they are known.
type CheckList struct {
	Runs []CheckRun
	// Head is the commit they are of.
	Head string
	// Truncated: the commit has more checks than Runs.
	Truncated bool
	// Failure says why they could not be read again; Runs are an older copy then.
	Failure string
}

// ThreadFacts are a thread's facts.
type ThreadFacts struct {
	ID, State, Status      string
	ProjectID, WorkspaceID string
	WorktreePath, Branch   string
	// Archived: the thread is archived (an open surface for it closes, context-gone).
	Archived bool
	// PullRequests are the thread's pull requests, the one to show first: its branch's
	// (an open one first), then the ones Claude linked, newest first; distinct.
	PullRequests []PullRequestRef
}

// PullRequestRef names a pull request.
type PullRequestRef struct {
	Slug   string // "owner/name"
	Number int
	URL    string
}

// ProjectFacts are a project's facts.
type ProjectFacts struct {
	ID, Name string
	// Slug is the GitHub "owner/name"; empty when origin is not on GitHub.
	Slug string
	Git  bool
}

// WorkspaceFacts are a workspace's facts.
type WorkspaceFacts struct {
	ID, Name string
	// Members are its projects' ids.
	Members []string
}

// CheckRun is one check on a pull request's head commit.
type CheckRun struct {
	Name     string `json:"name"`
	Workflow string `json:"workflow,omitempty"`
	// Status is GitHub's in the contract's spelling (queued, in-progress, completed, …);
	// Conclusion is set once completed (success, timed-out, …).
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	// App is the GitHub App slug of a check run ("github-actions"); empty for a status.
	App         string    `json:"app,omitempty"`
	URL         string    `json:"url,omitempty"`
	StartedAt   time.Time `json:"startedAt,omitzero"`
	CompletedAt time.Time `json:"completedAt,omitzero"`
}

// Provider is who ran a check (publicvalue.CheckProvider): "github-actions", another
// app's slug, or "status".
func (c CheckRun) Provider() string { return publicvalue.CheckProvider(c.App, c.URL) }

// hostFact computes one host fact for a context.
type hostFact func(e *factEnv) value

// hostFacts are the facts every predicate can read. Adding one is an entry here.
var hostFacts = map[string]hostFact{
	// thread: a thread is active (and known).
	"thread":        func(e *factEnv) value { _, ok := e.thread(); return boolValue(ok) },
	"thread.id":     func(e *factEnv) value { t, _ := e.thread(); return optString(t.ID) },
	"thread.state":  func(e *factEnv) value { t, _ := e.thread(); return optString(t.State) },
	"thread.status": func(e *factEnv) value { t, _ := e.thread(); return optString(t.Status) },
	"thread.branch": func(e *factEnv) value { t, _ := e.thread(); return optString(t.Branch) },
	// thread.pr: the thread has a pull request.
	"thread.pr": func(e *factEnv) value { t, _ := e.thread(); return boolValue(len(t.PullRequests) > 0) },
	// thread.pr.url, .number and .repo: that of its first one, always of the same.
	"thread.pr.url": func(e *factEnv) value { pr, _ := e.pullRequest(); return optString(pr.URL) },
	// thread.pr.urls: those of all of them, the first one first.
	"thread.pr.urls": func(e *factEnv) value {
		t, _ := e.thread()
		urls := make([]string, len(t.PullRequests))
		for i, p := range t.PullRequests {
			urls[i] = p.URL
		}
		return stringsValue(urls)
	},
	"thread.pr.number": func(e *factEnv) value {
		if pr, ok := e.pullRequest(); ok {
			return numberValue(float64(pr.Number))
		}
		return nullValue
	},
	"thread.pr.repo": func(e *factEnv) value { pr, _ := e.pullRequest(); return optString(pr.Slug) },
	// project: a project is active (the context's, else the thread's).
	"project":      func(e *factEnv) value { _, ok := e.project(); return boolValue(ok) },
	"project.id":   func(e *factEnv) value { p, _ := e.project(); return optString(p.ID) },
	"project.name": func(e *factEnv) value { p, _ := e.project(); return optString(p.Name) },
	"project.repo": func(e *factEnv) value { p, _ := e.project(); return optString(p.Slug) },
	"project.git":  func(e *factEnv) value { p, ok := e.project(); return boolValue(ok && p.Git) },
	"workspace":    func(e *factEnv) value { return boolValue(e.workspaceID() != "") },
	"workspace.id": func(e *factEnv) value { return optString(e.workspaceID()) },
	// pr.checks*: the checks of the context's pull request (contextPR; async: unknown until
	// fetched).
	"pr.checks":          func(e *factEnv) value { return e.checks(func(CheckRun) string { return "x" }).truthyList() },
	"pr.checks.provider": func(e *factEnv) value { return e.checks(CheckRun.Provider) },
	"pr.checks.app":      func(e *factEnv) value { return e.checks(func(c CheckRun) string { return c.App }) },
	"pr.checks.name":     func(e *factEnv) value { return e.checks(func(c CheckRun) string { return c.Name }) },
	"pr.checks.workflow": func(e *factEnv) value { return e.checks(func(c CheckRun) string { return c.Workflow }) },
	"pr.checks.url":      func(e *factEnv) value { return e.checks(func(c CheckRun) string { return c.URL }) },
	"pr.checks.conclusion": func(e *factEnv) value {
		return e.checks(func(c CheckRun) string { return c.Conclusion })
	},
}

// truthyList turns a checks list into "has any": unknown stays unknown, null false.
func (v value) truthyList() value {
	t := v.truthy()
	if t == triUnknown {
		return unknownValue
	}
	return boolValue(t == triTrue)
}

// HostFactNames lists the host facts, sorted.
func HostFactNames() []string {
	return slices.Sorted(maps.Keys(hostFacts))
}

// factEnv resolves the facts of one context, each looked up at most once.
type factEnv struct {
	m     *Manager
	uctx  command.Context
	cache map[string]value
	th    *ThreadFacts
	thOK  bool
	pr    *PullRequestRef
	prOK  bool
	cpr   *PullRequestRef
	cprOK bool
	pj    *ProjectFacts
	pjOK  bool
	// ck are the checks that every pr.checks fact of this context is of.
	ck *knownChecks
}

func (m *Manager) factEnv(uctx command.Context) *factEnv {
	return &factEnv{m: m, uctx: uctx, cache: map[string]value{}}
}

// lookup resolves a fact name.
func (e *factEnv) lookup(name string) value {
	if v, ok := e.cache[name]; ok {
		return v
	}
	var v value
	if f, ok := hostFacts[name]; ok {
		v = f(e)
	} else {
		plugin, key, _ := strings.Cut(name, ".")
		v = e.m.ctxFacts.get(e.m, plugin, key, e.uctx.ActiveThreadID, e.projectID())
	}
	e.cache[name] = v
	return v
}

func (e *factEnv) thread() (ThreadFacts, bool) {
	if e.th == nil {
		e.th = &ThreadFacts{}
		id := e.uctx.ActiveThreadID
		switch {
		case id == "":
		case e.m.opts.Facts == nil:
			// No fact source (tests): any thread id is a thread.
			*e.th, e.thOK = ThreadFacts{ID: id}, true
		default:
			*e.th, e.thOK = e.m.opts.Facts.Thread(id)
		}
	}
	return *e.th, e.thOK
}

func (e *factEnv) pullRequest() (PullRequestRef, bool) {
	if e.pr == nil {
		e.pr = &PullRequestRef{}
		if t, ok := e.thread(); ok && len(t.PullRequests) > 0 {
			*e.pr, e.prOK = t.PullRequests[0], true
		}
	}
	return *e.pr, e.prOK
}

// contextPR is the pull request the context is about: the pull request tab it is on
// (ActivePullRequest), else its thread's first pull request.
func (e *factEnv) contextPR() (PullRequestRef, bool) {
	if e.cpr == nil {
		e.cpr = &PullRequestRef{}
		if repo, n, err := command.ParsePullRequestRef(e.uctx.ActivePullRequest); err == nil {
			*e.cpr, e.cprOK = PullRequestRef{Slug: repo, Number: n, URL: fmt.Sprintf("https://github.com/%s/pull/%d", repo, n)}, true
		} else if e.uctx.ActivePullRequest == "" {
			*e.cpr, e.cprOK = e.pullRequest()
		}
	}
	return *e.cpr, e.cprOK
}

func (e *factEnv) projectID() string {
	if e.uctx.ActiveProjectID != "" {
		return e.uctx.ActiveProjectID
	}
	t, _ := e.thread()
	return t.ProjectID
}

func (e *factEnv) workspaceID() string {
	if e.uctx.ActiveWorkspaceID != "" {
		return e.uctx.ActiveWorkspaceID
	}
	t, _ := e.thread()
	return t.WorkspaceID
}

func (e *factEnv) worktreePath() string {
	if e.uctx.ActiveWorktreePath != "" {
		return e.uctx.ActiveWorktreePath
	}
	t, _ := e.thread()
	return t.WorktreePath
}

// workspace is the workspace of the context, when there is one that the host knows.
func (e *factEnv) workspace() (WorkspaceFacts, bool) {
	id := e.workspaceID()
	switch {
	case id == "":
		return WorkspaceFacts{}, false
	case e.m.opts.Facts == nil:
		return WorkspaceFacts{ID: id}, true
	}
	return e.m.opts.Facts.Workspace(id)
}

func (e *factEnv) project() (ProjectFacts, bool) {
	if e.pj == nil {
		e.pj = &ProjectFacts{}
		id := e.projectID()
		switch {
		case id == "":
		case e.m.opts.Facts == nil:
			*e.pj, e.pjOK = ProjectFacts{ID: id}, true
		default:
			*e.pj, e.pjOK = e.m.opts.Facts.Project(id)
		}
	}
	return *e.pj, e.pjOK
}

// checks is one string per check of the context's pull request (contextPR; empty strings
// dropped, distinct): null without a pull request, unknown until they are fetched, partial
// while some may be missing.
func (e *factEnv) checks(field func(CheckRun) string) value {
	pr, ok := e.contextPR()
	if !ok || e.m.opts.Facts == nil {
		return nullValue
	}
	if e.ck == nil {
		ck := e.m.checks.get(e.m, pr)
		e.ck = &ck
	}
	if !e.ck.known {
		return unknownValue
	}
	var out []string
	for _, r := range e.ck.runs {
		if s := field(r); s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	v := stringsValue(out)
	v.partial = e.ck.lacks != ""
	return v
}

// availability is a predicate's verdict for a context, with the reason when it is not
// available; unknown when it depends on checks that are not known (unavailable for now).
type availability struct {
	ok      bool
	unknown bool
	reason  string
}

// evalPredicate evaluates p (nil: true) in uctx. An unknown result is unavailable
// "for now".
func (m *Manager) evalPredicate(p *Predicate, uctx command.Context) availability {
	if p == nil {
		return availability{ok: true}
	}
	env := m.factEnv(uctx)
	switch p.eval(env.lookup) {
	case triTrue:
		return availability{ok: true}
	case triUnknown:
		// Only the checks are ever unknown or partial.
		known := "not known yet"
		if env.ck.final {
			known = "not known"
		}
		return availability{unknown: true, reason: known + " (" + p.src + " " + env.ck.lacks + ")"}
	}
	return availability{reason: "its condition does not hold here: " + p.src}
}

// factsJSON resolves p's facts for surface/open: what the predicate matched.
func (m *Manager) factsJSON(p *Predicate, uctx command.Context) map[string]json.RawMessage {
	if p == nil || len(p.facts) == 0 {
		return nil
	}
	env := m.factEnv(uctx)
	out := make(map[string]json.RawMessage, len(p.facts))
	for _, f := range p.facts {
		if b, err := json.Marshal(env.lookup(f)); err == nil {
			out[f] = b
		}
	}
	return out
}

// AvailabilityChanged is published when availability may have changed without a plugin
// changing: a pull request's checks arrived, are no longer all known, or are due to be
// tried again after a failure, or a plugin set a context fact. Clients re-list commands.
type AvailabilityChanged struct{ Epoch uint64 }

func (AvailabilityChanged) isPluginEvent() {}

// availabilityInterval spaces AvailabilityChanged events.
const availabilityInterval = 250 * time.Millisecond

// availabilityNotifier bumps the epoch and publishes AvailabilityChanged, at most once
// per interval (a burst of context/set calls is one re-list).
type availabilityNotifier struct {
	mu       sync.Mutex
	epoch    uint64
	pending  bool
	last     time.Time
	interval time.Duration
}

func (n *availabilityNotifier) changed(m *Manager) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.epoch++
	if n.pending {
		return
	}
	wait := n.interval - time.Since(n.last)
	if wait <= 0 {
		n.last = time.Now()
		bus.Publish[Event](m.opts.Bus, AvailabilityChanged{Epoch: n.epoch})
		return
	}
	n.pending = true
	time.AfterFunc(wait, func() {
		n.mu.Lock()
		n.pending, n.last = false, time.Now()
		ep := n.epoch
		n.mu.Unlock()
		bus.Publish[Event](m.opts.Bus, AvailabilityChanged{Epoch: ep})
	})
}

// Checks cache: the async pull request checks fact.
const (
	// checksFresh is how long fetched checks are used without a refresh; after it the
	// stale value still answers while a refresh runs. A safety net: the daemon
	// invalidates an entry when the GitHub poll sees its pull request's head or checks
	// move (InvalidatePullRequestChecks), so this only bounds a missed change.
	checksFresh = 10 * time.Minute
	// checksFetchTimeout bounds one fetch.
	checksFetchTimeout = 30 * time.Second
	// checksRetry is when checks that could not be read are tried again, doubling with each
	// failure in a row up to checksFresh.
	checksRetry = 15 * time.Second
	// checksKeep bounds the cache: entries unused this long go first.
	checksKeep = 10 * time.Minute
	checksMax  = 256
)

type checksEntry struct {
	list CheckList
	// known: there is a list, if an older one.
	known bool
	// failure says why the last fetch failed; "" when it did not.
	failure string
	// head is the commit the pull request was last said to have; "" when that is not known
	// or the list was read after it.
	head string
	// due is when a get fetches again.
	due      time.Time
	usedAt   time.Time
	fetching bool
	// again refetches once the running fetch ends: the entry was invalidated while it
	// ran, so its answer may predate the change.
	again bool
	// fails are the failed fetches in a row; retry announces that the next one is due.
	fails int
	retry *time.Timer
}

// checksState is what predicates see of an entry beside its runs.
type checksState struct{ known, failed, outdated, truncated bool }

func (e *checksEntry) state() checksState {
	return checksState{
		known: e.known, failed: e.failure != "", truncated: e.known && e.list.Truncated,
		outdated: e.known && e.head != "" && e.list.Head != "" && e.head != e.list.Head,
	}
}

// knownChecks is what is known of a pull request's checks. A check among runs is on the pull
// request. One that is not is absent only when lacks is empty.
type knownChecks struct {
	runs  []CheckRun
	known bool
	// lacks says why checks may be missing from runs, or why there are none yet, as the end
	// of a sentence about the predicate; "" when all are there. final: reading them again
	// will not change that.
	lacks string
	final bool
}

// answer is the entry as predicates read it. After a failed fetch, and until those of a new
// head are read, the older list serves: what it has still counts, so what depends on a
// check that is there does not come and go with each push or failure.
func (e *checksEntry) answer() knownChecks {
	k := knownChecks{runs: e.list.Runs, known: e.known}
	switch s := e.state(); {
	case s.failed:
		k.lacks = "waits on a pull request's checks, which could not be read: " + e.failure
	case !s.known:
		k.lacks = "waits on a pull request's checks"
	case s.outdated:
		k.lacks = "waits on the checks of a pull request's new commit"
	case s.truncated:
		k.lacks = fmt.Sprintf("needs all of a pull request's checks, and only %d could be listed", len(e.list.Runs))
		k.final = true
	}
	return k
}

// checksCache holds the pull requests' checks the predicates asked for. A miss
// schedules one fetch per pull request; its arrival publishes AvailabilityChanged.
type checksCache struct {
	mu      sync.Mutex
	entries map[string]*checksEntry
}

func prKey(pr PullRequestRef) string {
	return fmt.Sprintf("%s#%d", strings.ToLower(pr.Slug), pr.Number)
}

// get returns what is known of the checks of pr, scheduling a fetch when that is due.
func (c *checksCache) get(m *Manager, pr PullRequestRef) knownChecks {
	if pr.Slug == "" || pr.Number <= 0 {
		return knownChecks{known: true}
	}
	k := prKey(pr)
	now := m.opts.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = map[string]*checksEntry{}
	}
	e := c.entries[k]
	if e == nil {
		c.evictLocked(now)
		e = &checksEntry{}
		c.entries[k] = e
	}
	e.usedAt = now
	if !e.fetching && !now.Before(e.due) {
		e.fetching = true
		go c.fetch(m, pr, k)
	}
	return e.answer()
}

func (c *checksCache) evictLocked(now time.Time) {
	for k, e := range c.entries {
		if !e.fetching && now.Sub(e.usedAt) > checksKeep {
			c.dropLocked(k)
		}
	}
	for len(c.entries) >= checksMax {
		var oldest string
		var at time.Time
		for k, e := range c.entries {
			if !e.fetching && (oldest == "" || e.usedAt.Before(at)) {
				oldest, at = k, e.usedAt
			}
		}
		if oldest == "" {
			return
		}
		c.dropLocked(oldest)
	}
}

func (c *checksCache) dropLocked(k string) {
	if t := c.entries[k].retry; t != nil {
		t.Stop()
	}
	delete(c.entries, k)
}

func (c *checksCache) fetch(m *Manager, pr PullRequestRef, k string) {
	ctx, cancel := context.WithTimeout(context.Background(), checksFetchTimeout)
	list, err := m.opts.Facts.PullRequestChecks(ctx, pr.Slug, pr.Number)
	cancel()
	failure := list.Failure
	if err != nil {
		failure = err.Error()
		m.log.Debug("plugin facts: pull request checks", "pr", k, "err", err)
	}
	c.mu.Lock()
	e := c.entries[k]
	if e == nil {
		c.mu.Unlock()
		return
	}
	was, runs := e.state(), e.list.Runs
	if err == nil {
		e.list, e.known = list, true
	}
	e.failure = shortFailure(failure)
	if e.failure == "" && !e.again {
		e.head = "" // GitHub just said which it is
	}
	changed := was != e.state() || !sameChecks(runs, e.list.Runs)
	c.scheduleLocked(m, e)
	if e.fetching = e.again; e.again {
		e.again = false
		go c.fetch(m, pr, k)
	}
	c.mu.Unlock()
	if changed {
		m.avail.changed(m)
	}
}

// scheduleLocked says when the checks of e, just fetched, are read again. Failed ones keep
// conditions unknown, so when their time comes it is announced, for nothing else may have the
// clients ask then. Those that still show such a condition ask, which fetches; with nobody
// asking it ends there.
func (c *checksCache) scheduleLocked(m *Manager, e *checksEntry) {
	if e.retry != nil {
		e.retry.Stop()
		e.retry = nil
	}
	if e.failure == "" {
		e.fails, e.due = 0, m.opts.Now().Add(checksFresh)
		return
	}
	wait := checksFresh
	if e.fails < 6 { // 15 s doubled six times is more than checksFresh
		wait = min(checksRetry<<e.fails, checksFresh)
	}
	e.fails++
	e.due = m.opts.Now().Add(wait)
	e.retry = time.AfterFunc(wait, func() { m.avail.changed(m) })
}

// shortFailure is an error as one line of a reason.
func shortFailure(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > 200 {
		s = string(r[:200]) + "…"
	}
	return s
}

// invalidate marks pr's checks stale and refetches them now (the next get would): an
// entry exists only while predicates use it (checksKeep). The fetch publishes
// AvailabilityChanged when the result differs. A pull request nobody asked about is
// left alone. With another head than the list is of, the list is partial from now on, and
// that is announced too.
func (c *checksCache) invalidate(m *Manager, pr PullRequestRef, head string) {
	k := prKey(pr)
	c.mu.Lock()
	e := c.entries[k]
	if e == nil {
		c.mu.Unlock()
		return
	}
	was := e.state()
	if head != "" {
		e.head = head
	}
	changed := was != e.state()
	if e.fetching {
		e.again = true
	} else {
		e.fetching = true
		go c.fetch(m, pr, k)
	}
	c.mu.Unlock()
	if changed {
		m.avail.changed(m)
	}
}

// InvalidatePullRequestChecks tells the store a pull request's checks changed (the
// daemon calls it on the gh store's events): the pr.checks fact refetches them if a
// predicate uses them, and availability is re-announced when they differ. head is the
// commit the pull request has now, "" when the event does not say.
func (m *Manager) InvalidatePullRequestChecks(slug string, number int, head string) {
	if slug == "" || number <= 0 {
		return
	}
	m.checks.invalidate(m, PullRequestRef{Slug: slug, Number: number}, head)
}

// InvalidateAllPullRequestChecks tells the store any pull request's checks may have changed
// (the daemon missed some of the gh store's events). Every entry goes stale and availability
// is re-announced, so only the checks predicates still ask for are fetched again.
func (m *Manager) InvalidateAllPullRequestChecks() {
	m.checks.mu.Lock()
	for _, e := range m.checks.entries {
		e.due, e.again = time.Time{}, e.fetching
	}
	m.checks.mu.Unlock()
	m.avail.changed(m)
}

// sameChecks compares what predicates read of two check lists.
func sameChecks(a, b []CheckRun) bool {
	key := func(rs []CheckRun) []string {
		out := make([]string, len(rs))
		for i, r := range rs {
			out[i] = r.Provider() + "\x00" + r.App + "\x00" + r.Name + "\x00" + r.Workflow + "\x00" + r.URL + "\x00" + r.Conclusion
		}
		slices.Sort(out)
		return out
	}
	return slices.Equal(key(a), key(b))
}

// Plugin facts: context/set.
const (
	// maxContextFacts bounds the facts one plugin keeps (every scope together).
	maxContextFacts = 1000
	maxFactString   = 1024
	maxFactList     = 100
	// maxFactScopeID bounds a fact's thread or project id (ids are short; a fact keyed
	// by megabytes of id would hold them).
	maxFactScopeID = 256
)

var contextKeyPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$`)

// pluginFacts are one plugin process's context facts: scope ("", "thread:<id>",
// "project:<id>") → key → value. They belong to the run (conn) that set them, so a
// restarted plugin starts with none.
type pluginFacts struct {
	conn  *hostkit.Conn
	n     int
	scope map[string]map[string]value
}

// contextFacts are every plugin's context facts.
type contextFacts struct {
	mu sync.Mutex
	by map[string]*pluginFacts
}

// set records a fact for the plugin's run conn; it reports whether it changed.
func (c *contextFacts) set(conn *hostkit.Conn, plugin, scope, key string, v value) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.by == nil {
		c.by = map[string]*pluginFacts{}
	}
	pf := c.by[plugin]
	if pf == nil || pf.conn != conn {
		pf = &pluginFacts{conn: conn, scope: map[string]map[string]value{}}
		c.by[plugin] = pf
	}
	vals := pf.scope[scope]
	old, had := vals[key]
	if v.k == vNull {
		if !had {
			return false, nil
		}
		delete(vals, key)
		if len(vals) == 0 {
			delete(pf.scope, scope) // else set-then-clear over many thread ids grows the map
		}
		pf.n--
		return true, nil
	}
	if had && valuesEqual(old, v) {
		return false, nil
	}
	if !had && pf.n >= maxContextFacts {
		return false, fmt.Errorf("at most %d context facts per plugin", maxContextFacts)
	}
	if vals == nil {
		vals = map[string]value{}
		pf.scope[scope] = vals
	}
	vals[key] = v
	if !had {
		pf.n++
	}
	return true, nil
}

func valuesEqual(a, b value) bool {
	if a.k != b.k {
		return false
	}
	if a.k == vList {
		return slices.EqualFunc(a.list, b.list, scalarEqual)
	}
	return scalarEqual(a, b)
}

// get resolves <plugin>.<key>: the thread's fact, else the project's, else the global
// one; null when unset or set by an earlier run of the plugin.
func (c *contextFacts) get(m *Manager, plugin, key, threadID, projectID string) value {
	conn := m.conn(plugin)
	c.mu.Lock()
	defer c.mu.Unlock()
	pf := c.by[plugin]
	if pf == nil || conn == nil || pf.conn != conn {
		return nullValue
	}
	for _, s := range []string{scopeThread(threadID), scopeProject(projectID), ""} {
		if s == "-" {
			continue
		}
		if v, ok := pf.scope[s][key]; ok {
			return v
		}
	}
	return nullValue
}

func scopeThread(id string) string {
	if id == "" {
		return "-"
	}
	return "thread:" + id
}

func scopeProject(id string) string {
	if id == "" {
		return "-"
	}
	return "project:" + id
}

// conn returns the plugin's live connection; nil when it is not running.
func (m *Manager) conn(name string) *hostkit.Conn {
	conn, _, _ := m.run(name)
	return conn
}

// run is conn, with what its pages belong to: the session in their binding, and what closes when
// the plugin is stopped or replaced.
func (m *Manager) run(name string) (conn *hostkit.Conn, session string, stop <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entries[name]
	if e == nil || e.actor == nil || e.state != StateRunning {
		return nil, "", nil
	}
	return e.actor.running(), e.actor.pageSession, e.actor.stopCh
}

// contextSet serves context/set: a plugin's predicate fact.
func (a *actor) contextSet(params json.RawMessage) {
	var p struct {
		Key     string          `json:"key"`
		Value   json.RawMessage `json:"value"`
		Thread  string          `json:"thread"`
		Project string          `json:"project"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		a.hostLog("bad context/set: %v", err)
		return
	}
	key := strings.TrimPrefix(p.Key, a.name+".")
	if len(key) > 64 || !contextKeyPattern.MatchString(key) {
		a.hostLog("refused context/set: key %q must match %s (64 characters at most)", p.Key, contextKeyPattern)
		return
	}
	if p.Thread != "" && p.Project != "" {
		a.hostLog("refused context/set %s: a fact is for a thread or a project, not both", key)
		return
	}
	if len(p.Thread) > maxFactScopeID || len(p.Project) > maxFactScopeID {
		a.hostLog("refused context/set %s: a thread or project id is at most %d bytes", key, maxFactScopeID)
		return
	}
	var raw any
	dec := json.NewDecoder(strings.NewReader(string(p.Value)))
	if len(p.Value) > 0 {
		if err := dec.Decode(&raw); err != nil {
			a.hostLog("refused context/set %s: %v", key, err)
			return
		}
	}
	v, err := valueFromJSON(raw, 0)
	if err == nil {
		err = checkFactValue(v)
	}
	if err != nil {
		a.hostLog("refused context/set %s: %v", key, err)
		return
	}
	scope := ""
	switch {
	case p.Thread != "":
		scope = "thread:" + p.Thread
	case p.Project != "":
		scope = "project:" + p.Project
	}
	conn := a.running()
	if conn == nil {
		return
	}
	changed, err := a.m.ctxFacts.set(conn, a.name, scope, key, v)
	if err != nil {
		a.hostLog("refused context/set %s: %v", key, err)
		return
	}
	if changed {
		a.m.avail.changed(a.m)
	}
}

func checkFactValue(v value) error {
	switch v.k {
	case vString:
		if len(v.s) > maxFactString {
			return fmt.Errorf("a string fact is at most %d bytes", maxFactString)
		}
	case vList:
		if len(v.list) > maxFactList {
			return fmt.Errorf("a list fact holds at most %d values", maxFactList)
		}
		for _, x := range v.list {
			if err := checkFactValue(x); err != nil {
				return err
			}
		}
	}
	return nil
}
