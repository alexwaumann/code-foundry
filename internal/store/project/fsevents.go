package project

import (
	"context"
	"log/slog"
	"path/filepath"
	"slices"
	"sync/atomic"
	"time"

	"github.com/fsnotify/fsevents"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// The store's one FSEvents stream.
//
// FSEvents is recursive and costs no file descriptor per directory, so one stream over
// the managed worktree root, every project directory, and every worktree outside both
// sees an edit anywhere in any worktree. The stream is recreated whenever that set of
// paths changes (a project registered or unregistered, a worktree outside the roots
// appearing or going away); reconcile and Unregister ask for that through sync.
//
// Two goroutines:
//
//   - run owns the stream: it is the only goroutine that makes cgo calls (create,
//     start, stop), as the terminal actor is for libghostty-vt.
//   - dispatch reads the batches the stream's callback (on a dispatch queue thread
//     inside the fsevents package) sends on events, routes them, and triggers the
//     debouncer. It never waits on run, so a callback blocked on a full channel
//     cannot deadlock a Stop that waits for it.
//
// Every stream run creates sends on the same channel, so replacing a stream needs no
// channel handover: the new one starts (since now) before the old one stops, and the
// overlap at most delivers an event twice, which the debouncer absorbs.

const (
	// streamLatency is how long FSEvents coalesces after delivering a batch. With
	// NoDefer the first event after a quiet period is delivered at once.
	streamLatency = 250 * time.Millisecond
	// streamFlags: per-file events (so a path names the file, not its directory), on
	// the leading edge, and RootChanged when a root itself moves.
	streamFlags = fsevents.FileEvents | fsevents.NoDefer | fsevents.WatchRoot
	// eventBuffer is how many batches the callback can queue before it blocks.
	eventBuffer = 256
	// retryFirst and retryMost are how long after a stream failed to start it is tried
	// again, twice as long each time. The poll looks at the projects meanwhile, but only
	// every few minutes, and trying costs nothing.
	retryFirst = 2 * time.Second
	retryMost  = time.Minute
)

// streamSource starts an event stream over paths that sends its batches on events, and
// returns the func that stops it. fseventsSource is the store's; tests drive the store
// through a source they control (fakestream_test.go), so only the tests about FSEvents
// itself wait on fseventsd.
type streamSource func(paths []string, events chan []fsevents.Event) (stop func(), err error)

// fseventsSource starts a real FSEvents stream, since now.
func fseventsSource(paths []string, events chan []fsevents.Event) (func(), error) {
	es := &fsevents.EventStream{Events: events, Paths: paths, Latency: streamLatency, Flags: streamFlags}
	if err := es.Start(); err != nil {
		return nil, err
	}
	return es.Stop, nil
}

// quietSource starts a stream that tells of nothing (Options.QuietStream).
func quietSource([]string, chan []fsevents.Event) (func(), error) { return func() {}, nil }

type fsWatcher struct {
	log *slog.Logger
	// source starts the stream (fseventsSource outside tests).
	source streamSource
	// paths returns the stream paths the store wants now.
	paths func() []string
	// route handles one batch; it must not block on the watcher.
	route func([]fsevents.Event)

	events  chan []fsevents.Event
	resync  chan chan struct{}
	stopped chan struct{} // closed once run has stopped the last stream
	// running is the paths of the stream that runs now, nil when none does: what it tells of
	// covers. Written only by run.
	running atomic.Pointer[[]string]
}

// covers is whether the stream that runs now tells of every change below dir (TreeMark).
func (w *fsWatcher) covers(dir string) bool {
	paths := w.running.Load()
	return paths != nil && slices.ContainsFunc(*paths, func(root string) bool { return fsx.Within(root, dir) })
}

func newFSWatcher(log *slog.Logger, source streamSource, paths func() []string, route func([]fsevents.Event)) *fsWatcher {
	if source == nil {
		source = fseventsSource
	}
	return &fsWatcher{
		log:     log,
		source:  source,
		paths:   paths,
		route:   route,
		events:  make(chan []fsevents.Event, eventBuffer),
		resync:  make(chan chan struct{}),
		stopped: make(chan struct{}),
	}
}

// run owns the stream until ctx is done.
func (w *fsWatcher) run(ctx context.Context) {
	var (
		cur      func() // stops the current stream
		curPaths []string
		failed   time.Duration // how long the last failure waits to be tried again; 0: it started
	)
	retry := time.NewTimer(0)
	retry.Stop()
	defer retry.Stop()
	apply := func() {
		want := w.paths()
		if slices.Equal(want, curPaths) {
			failed = 0
			return
		}
		var next func()
		if len(want) > 0 {
			var err error
			if next, err = w.source(want, w.events); err != nil {
				// curPaths stays what it was, so the next sync tries again too.
				level := slog.LevelWarn
				if failed > 0 {
					level = slog.LevelDebug // the same trouble
				}
				failed = min(max(2*failed, retryFirst), retryMost)
				retry.Reset(failed)
				w.log.Log(ctx, level, "fsevents stream failed to start", "paths", want, "retry", failed, "err", err)
				return
			}
		}
		if failed > 0 {
			failed = 0
			retry.Stop()
			w.missed(ctx, want, curPaths)
		}
		// Once the new stream runs, and before the old one stops: each tells of what happens
		// below its paths from its start to its stop.
		w.running.Store(&want)
		if cur != nil {
			cur()
		}
		cur, curPaths = next, want
		w.log.Debug("fsevents stream", "paths", want)
	}
	apply()
	for {
		select {
		case <-ctx.Done():
			w.running.Store(nil)
			if cur != nil {
				cur()
			}
			close(w.stopped)
			return
		case done := <-w.resync:
			apply()
			close(done)
		case <-retry.C:
			apply()
		}
	}
}

// missed has everything below paths read again that was not below those of the stream that
// ran until now: a stream tells nothing of what happened before it started.
func (w *fsWatcher) missed(ctx context.Context, paths, seen []string) {
	var evs []fsevents.Event
	for _, p := range paths {
		if !slices.Contains(seen, p) {
			evs = append(evs, fsevents.Event{Path: p, Flags: fsevents.MustScanSubDirs})
		}
	}
	select {
	case w.events <- evs:
	case <-ctx.Done():
	}
}

// dispatch routes batches until run has stopped the stream.
func (w *fsWatcher) dispatch() {
	for {
		select {
		case <-w.stopped:
			return
		case evs := <-w.events:
			w.route(evs)
		}
	}
}

// sync makes the stream match paths() before it returns (or ctx is done).
func (w *fsWatcher) sync(ctx context.Context) {
	done := make(chan struct{})
	select {
	case w.resync <- done:
	case <-ctx.Done():
		return
	case <-w.stopped:
		return
	}
	select {
	case <-done:
	case <-ctx.Done():
	}
}

// streamPaths is the paths func of the store's watcher: every known worktree root and
// project directory, plus the managed worktree root.
func (g *Git) streamPaths() []string {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return streamRoots(g.routes, g.wtRootReal)
}

// onEvents is the route func of the store's watcher. It maps a batch of fs events to
// job keys under one read lock of the routing table, then triggers each key once per
// debouncer. Edits
// in a worktree's tree go to treeDeb (1 s), everything else to deb (300 ms). The same
// key from both routes keeps two independent timers; the scheduler merges the requests.
// Tree edits in a live worktree are also collected per path for its files job.
func (g *Git) onEvents(evs []fsevents.Event) {
	type routed struct {
		key  jobKey
		tree bool
	}
	type hit struct {
		path  string
		flags fsevents.EventFlags
		n     int
	}
	type treeHit struct {
		key   jobKey // the worktree's status job
		path  string
		flags fsevents.EventFlags
	}
	hits := map[routed]*hit{}
	var (
		order     []routed
		treeHits  []treeHit
		refsDirty map[string]bool
	)
	addHit := func(k jobKey, tree bool, path string, flags fsevents.EventFlags) {
		r := routed{key: k, tree: tree}
		if h := hits[r]; h != nil {
			h.n++
			return
		}
		hits[r] = &hit{path: path, flags: flags, n: 1}
		order = append(order, r)
	}
	markRefsDirty := func(pid string) {
		if refsDirty == nil {
			refsDirty = map[string]bool{}
		}
		refsDirty[pid] = true
	}
	g.mu.RLock()
	for _, ev := range evs {
		clean := filepath.Clean(ev.Path)
		if pid, ok := refsChangedProject(g.routes, clean, ev.Flags); ok {
			markRefsDirty(pid)
		}
		keys, tree, in := eventKeys(g.routes, clean, ev.Flags)
		g.heardLocked(in)
		if ev.Flags&rescanFlags != 0 {
			for _, k := range keys {
				if k.kind == jobStatus {
					g.heardLocked(k)
				}
			}
		}
		if tree {
			treeHits = append(treeHits, treeHit{key: keys[0], path: clean, flags: ev.Flags})
		}
		for _, k := range keys {
			addHit(k, tree, ev.Path, ev.Flags)
			if ev.Flags&rescanFlags != 0 && k.projectID != "" {
				markRefsDirty(k.projectID)
			}
		}
		// When a non-default remote-tracking ref moves (e.g. `git push` or fetch on a
		// feature branch), resolveBase will see an unchanged default base and skip
		// fanning out. Refresh only the worktrees tracking/on that specific branch.
		if pid, ref, ok := remoteRefFor(g.routes, clean, ev.Flags); ok {
			if st := g.projects[pid]; st != nil {
				m := st.meta.Load()
				switch {
				case ref == "origin/"+m.DefaultBranch:
				case opsOf(ev.Flags).has(opRemove):
					// A loose ref removed: `fetch --prune`, or `pack-refs --prune` moving
					// it into packed-refs unchanged (auto maintenance since git 2.54).
					// The upstream check refreshes only a worktree whose upstream it
					// changed (upstreams.go).
					addHit(jobKey{kind: jobUpstreams, projectID: pid}, false, ev.Path, ev.Flags)
				default:
					branch := ref[len("origin/"):]
					for p, slot := range st.wts {
						w := slot.cur.Load()
						if w.Status.Upstream == ref || w.Branch == branch {
							addHit(jobKey{kind: jobStatus, projectID: pid, path: p}, false, ev.Path, ev.Flags)
						}
					}
				}
			}
		}
	}
	g.mu.RUnlock()
	for pid := range refsDirty {
		g.refsCache.invalidate(pid)
		g.deb.trigger(jobKey{kind: jobRefs, projectID: pid})
	}
	now := time.Now()
	fetchSuppress := max(2*g.deb.window, 500*time.Millisecond)
	for _, r := range order {
		k, h := r.key, hits[r]
		if k.kind == jobBase && g.fetches.suppressing(k.projectID, now, fetchSuppress) {
			g.log.Debug("fs event coalesced with store fetch", "path", h.path, "project", k.projectID)
			continue
		}
		if h.flags&rescanFlags != 0 {
			g.log.Info("fs events need a rescan", "path", h.path, "flags", uint32(h.flags), "project", k.projectID)
		} else {
			g.log.Debug("fs event", "path", h.path, "ops", opsOf(h.flags).String(), "job", k.kind.String(),
				"project", k.projectID, "worktree", k.path, "tree", r.tree, "events", h.n)
		}
		if r.tree {
			g.treeDeb.triggerWindow(k, g.treeWindow(k))
		} else {
			g.deb.trigger(k)
		}
	}
	// A live worktree's tree hits also feed its file changes (files.go), flushed on the
	// same tree window. A delivery's hits go in together and trigger once: a window that
	// closed partway through them would split one delivery into two files events.
	live := map[string]bool{}
	files := map[jobKey][]fileHit{}
	var filesOrder []jobKey
	for _, h := range treeHits {
		isLive, ok := live[h.key.path]
		if !ok {
			isLive = g.isLive(h.key.path)
			live[h.key.path] = isLive
		}
		if !isLive {
			continue
		}
		if rel, ok := treeFile(h.key.path, h.path); ok {
			fk := filesJob(h.key.projectID, h.key.path)
			if _, ok := files[fk]; !ok {
				filesOrder = append(filesOrder, fk)
			}
			files[fk] = append(files[fk], fileHit{rel, h.flags})
		}
	}
	for _, fk := range filesOrder {
		g.files.addAll(fk, files[fk], now)
		g.treeDeb.triggerWindow(fk, g.treeWindow(fk))
	}
}

// resolveMissing resolves p's symlinks, or its nearest existing ancestor's when p does
// not exist yet (the managed worktree root before the first worktree): FSEvents
// reports real paths (/private/var/..., never /var/...).
func resolveMissing(p string) string {
	p = filepath.Clean(p)
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	parent := filepath.Dir(p)
	if parent == p {
		return p
	}
	return filepath.Join(resolveMissing(parent), filepath.Base(p))
}
