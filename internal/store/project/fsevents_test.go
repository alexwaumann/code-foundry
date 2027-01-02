package project

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/fsnotify/fsevents"
)

// Two kinds of test here:
//
//   - What an event leads to (routing, debounce, stream paths) runs on the test's own
//     event source (fakestream_test.go), so it never waits on fseventsd.
//   - That a real FSEvents stream over the store's roots delivers, and that its real
//     flags work with the store, runs on a streamRecorder. fseventsd serves the whole Mac:
//     one that is behind delivers an event minutes late (a stream stood still for 2m15s),
//     out of order, and one in a bad state (after its event table overflowed) drops some
//     without a flag. So a test writes again until an event comes where what it checks
//     allows that (writeUntilDelivered, catchUp), and otherwise waits up to lateMost and
//     says which of the two failed: fseventsd or the store.

// fseventsTests is the name of every test on a real FSEvents stream. make check runs them in a
// step of their own, first and alone (fsevents-test in the Makefile): fseventsd serves the whole
// Mac, and the check's own builds keep it busy.
const fseventsTests = "TestFSEvents"

// requireFSEvents skips the test when an FSEvents stream cannot be started here, and otherwise
// waits until the service delivers at all (serviceComesRound), once for the process.
func requireFSEvents(t *testing.T) {
	t.Helper()
	if !strings.HasPrefix(t.Name(), fseventsTests) {
		t.Fatalf("%s waits on a real FSEvents stream: name it %s… so that make check runs it in its step, first and alone", t.Name(), fseventsTests)
	}
	es := &fsevents.EventStream{Paths: []string{t.TempDir()}, Latency: streamLatency, Flags: streamFlags}
	if err := es.Start(); err != nil {
		t.Skipf("FSEvents unavailable: %v", err)
	}
	es.Stop()
	serviceOnce.Do(func() { serviceErr = serviceComesRound(serviceWait) })
	if serviceErr != nil {
		t.Fatal(serviceErr)
	}
}

var (
	serviceOnce sync.Once
	serviceErr  error
)

// serviceWait is how long serviceComesRound waits: a stream has stood still for 2m15s and then
// delivered everything, and the step's go test -timeout (10 minutes) leaves the tests time after.
const serviceWait = 5 * time.Minute

// serviceComesRound writes a file into a folder of its own on a stream of its own, a new one
// each few seconds, until the stream delivers one of them, for at most wait. It tells a machine
// whose file event service is behind from a test that fails.
func serviceComesRound(wait time.Duration) error {
	dir, err := os.MkdirTemp("", "cf-fsevents-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	if dir, err = filepath.EvalSymlinks(dir); err != nil {
		return err
	}
	events := make(chan []fsevents.Event, eventBuffer)
	es := &fsevents.EventStream{Events: events, Paths: []string{dir}, Latency: streamLatency, Flags: streamFlags}
	if err := es.Start(); err != nil {
		return err
	}
	defer es.Stop()
	start := time.Now()
	deadline := time.After(wait)
	written := map[string]bool{}
	write := func() error {
		p := filepath.Join(dir, fmt.Sprintf("probe-%d", len(written)))
		written[p] = true
		return os.WriteFile(p, []byte("probe\n"), 0o644)
	}
	if err := write(); err != nil {
		return err
	}
	again := time.NewTicker(5 * time.Second)
	defer again.Stop()
	for {
		select {
		case b := <-events:
			for _, e := range b {
				if written[filepath.Clean(e.Path)] {
					return nil
				}
			}
		case <-again.C:
			if err := write(); err != nil {
				return err
			}
		case <-deadline:
			return fmt.Errorf("this Mac's file event service (fseventsd) delivered no event for %d files written into a new folder in %v: "+
				"it is behind with other work on the Mac, which is no fault of the branch. Check again when the machine is quieter",
				len(written), time.Since(start).Round(time.Second))
		}
	}
}

// streamRecorder is a real-FSEvents source that records every event it delivers to the
// store.
type streamRecorder struct {
	mu      sync.Mutex
	running []string
	log     []string // delivered paths, in order
	probes  int
}

func (r *streamRecorder) source(paths []string, events chan []fsevents.Event) (func(), error) {
	tee := make(chan []fsevents.Event, eventBuffer)
	stop, err := fseventsSource(paths, tee)
	if err != nil {
		return nil, err
	}
	done := make(chan struct{})
	go func() {
		for {
			select {
			case <-done:
				return
			case b := <-tee:
				r.mu.Lock()
				for _, e := range b {
					r.log = append(r.log, filepath.Clean(e.Path))
				}
				r.mu.Unlock()
				select {
				case events <- b:
				case <-done:
					return
				}
			}
		}
	}()
	r.mu.Lock()
	r.running = slices.Clone(paths)
	r.mu.Unlock()
	return func() {
		stop()
		close(done)
		r.mu.Lock()
		defer r.mu.Unlock()
		if slices.Equal(r.running, paths) {
			r.running = nil
		}
	}, nil
}

// lateMost is how long a wait on a real event lasts: more than the longest late event seen
// (2m15s), and within the step's go test -timeout. rewriteEvery is how often a test that can
// write again does.
const (
	lateMost     = 3 * time.Minute
	rewriteEvery = 5 * time.Second
)

// eventLost is what a failure says when fseventsd delivered nothing.
const eventLost = "fseventsd delivered nothing, so the store was never asked to act. A file event service that is " +
	"behind or in a bad state (its event table overflowed) drops events without a flag; this is the Mac, not the branch"

// mark is a position in the delivery log: waitDelivered looks only after it.
func (r *streamRecorder) mark() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.log)
}

// waitRunning waits until the store has started a stream whose paths satisfy pred.
func (r *streamRecorder) waitRunning(t *testing.T, what string, pred func([]string) bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		r.mu.Lock()
		ok := pred(r.running)
		r.mu.Unlock()
		if ok {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the store started no stream with %s in 10s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// deliveredSince reports whether the stream has delivered an event since mark for which
// match is true.
func (r *streamRecorder) deliveredSince(mark int, match func(path string) bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.ContainsFunc(r.log[mark:], match)
}

// waitDelivered waits until the stream has delivered an event for each of paths since
// mark, for at most lateMost: for writes that cannot be made again without changing what
// the test checks.
func (r *streamRecorder) waitDelivered(t *testing.T, mark int, paths ...string) {
	t.Helper()
	start := time.Now()
	for {
		var missing []string
		for _, p := range paths {
			if !r.deliveredSince(mark, func(d string) bool { return d == p }) {
				missing = append(missing, p)
			}
		}
		if len(missing) == 0 {
			t.Logf("FSEvents delivered %d paths in %v", len(paths), time.Since(start).Round(time.Millisecond))
			return
		}
		if time.Since(start) > lateMost {
			t.Fatalf("no event for %s in %v: %s", strings.Join(missing, ", "), lateMost, eventLost)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// writeUntilDelivered writes content to p, and again every rewriteEvery, until the stream
// delivers an event for p, for at most lateMost: each write is another chance for an event
// that fseventsd may drop.
func (r *streamRecorder) writeUntilDelivered(t *testing.T, p, content string) {
	t.Helper()
	r.writeUntilOne(t, func(int) string { writeFile(t, p, content); return p })
}

// writeUntilOne calls write, which writes a file and returns its path, every rewriteEvery
// until the stream has delivered an event for one of the paths written, for at most lateMost.
func (r *streamRecorder) writeUntilOne(t *testing.T, write func(n int) string) {
	t.Helper()
	mark := r.mark()
	start := time.Now()
	written := map[string]bool{}
	for n := 1; ; n++ {
		written[write(n)] = true
		next := time.Now().Add(rewriteEvery)
		for time.Now().Before(next) {
			if r.deliveredSince(mark, func(d string) bool { return written[d] }) {
				t.Logf("FSEvents delivered one of %d writes in %v", n, time.Since(start).Round(time.Millisecond))
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		if time.Since(start) > lateMost {
			t.Fatalf("no event for %d writes in %v: %s", n, lateMost, eventLost)
		}
	}
}

// catchUp writes a probe file in dir (inside the stream, where no route acts on it), a new
// one each rewriteEvery, until the stream delivers one: the stream watches dir and delivers.
// It does not show that the setup's events have all come: under load fseventsd delivers out
// of order (one 33 s late, after events written 30 s after it) and drops some. What a late
// setup event could stand in for, each test checks itself.
func (r *streamRecorder) catchUp(t *testing.T, dir string) {
	t.Helper()
	r.writeUntilOne(t, func(int) string {
		r.mu.Lock()
		r.probes++
		p := filepath.Join(dir, fmt.Sprintf("cf-probe-%d", r.probes))
		r.mu.Unlock()
		writeFile(t, p, "probe\n")
		return p
	})
}

// A real FSEvents stream over the store's roots delivers an edit anywhere in a worktree:
// nested files in the main checkout, in a managed worktree, and in a hand-made worktree
// outside both roots, which the stream gains when a reconcile lists it. What each event
// leads to is TestStreamPathsFollowTheWorktrees's and the routing tests' concern.
func TestFSEventsNestedEdits(t *testing.T) {
	requireFSEvents(t)
	f := newFixture(t)
	rec := &streamRecorder{}
	h := startHarness(t, "", Options{WorktreeRoot: filepath.Join(f.base, "wt"), streams: rec.source})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	managed, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "feat"})
	if err != nil {
		t.Fatal(err)
	}
	hand := filepath.Join(f.base, "hand")
	git(t, f.project, "worktree", "add", "-q", "-b", "hand", hand)
	// The refresh lists it; the stream is recreated with its root.
	if err := h.store.Refresh(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	rec.waitRunning(t, "the hand-made worktree", func(p []string) bool { return slices.Contains(p, hand) })
	rec.catchUp(t, filepath.Join(f.project, ".git"))

	// The event that matters is the test's own for p, so a late setup event cannot stand in
	// for it; Modified is 1 only once p is written, so one can at most bring the refresh on.
	for _, wt := range []string{f.project, managed.Path, hand} {
		p := filepath.Join(wt, "sub", "x.txt")
		rec.writeUntilDelivered(t, p, "changed in "+wt+"\n")
		h.waitForLate("the store's refresh after the nested edit in "+wt, worktreeUpdated(wt, func(w Worktree) bool { return w.Status.Modified == 1 }))
	}
}

// The stream's paths follow the worktrees: the managed root, the project, and a
// hand-made worktree outside both once a reconcile lists it, until it is removed; an
// unregistered project leaves. Edits anywhere in each root refresh it.
func TestStreamPathsFollowTheWorktrees(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{WorktreeRoot: filepath.Join(f.base, "wt")})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	managed, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "feat"})
	if err != nil {
		t.Fatal(err)
	}
	hand := filepath.Join(f.base, "hand")
	git(t, f.project, "worktree", "add", "-q", "-b", "hand", hand)
	h.fsChanged()
	h.waitFor("hand-made worktree", func(ev Event) bool {
		u, ok := ev.(ProjectUpdated)
		return ok && len(u.Project.Worktrees) == 3
	})
	h.waitStreamRunning("the hand-made worktree", func(p []string) bool { return slices.Contains(p, hand) })
	if got, want := h.fake.running(), []string{hand, f.project, filepath.Join(f.base, "wt")}; !slices.Equal(got, want) {
		t.Fatalf("stream paths = %v, want %v", got, want)
	}

	for _, wt := range []string{f.project, managed.Path, hand} {
		writeFile(t, filepath.Join(wt, "sub", "x.txt"), "changed in "+wt+"\n")
		h.fsChanged()
		h.waitFor("nested edit in "+wt, worktreeUpdated(wt, func(w Worktree) bool { return w.Status.Modified == 1 }))
		if err := os.MkdirAll(filepath.Join(wt, "sub", "deeper"), 0o755); err != nil {
			t.Fatal(err)
		}
		writeFile(t, filepath.Join(wt, "sub", "deeper", "new.txt"), "n\n")
		h.fsChanged()
		h.waitFor("nested new file in "+wt, worktreeUpdated(wt, func(w Worktree) bool { return w.Status.Untracked == 1 }))
	}

	// Removing the hand-made worktree drops it from the stream.
	git(t, f.project, "worktree", "remove", "--force", hand)
	h.fsChanged()
	h.waitFor("hand-made worktree removed", func(ev Event) bool {
		rm, ok := ev.(WorktreeRemoved)
		return ok && rm.Path == hand
	})
	h.waitStreamRunning("no hand-made worktree", func(p []string) bool { return len(p) > 0 && !slices.Contains(p, hand) })

	// Unregistering drops the project; the managed root stays.
	if err := h.store.Unregister(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if got := h.fake.running(); !slices.Equal(got, []string{filepath.Join(f.base, "wt")}) {
		t.Fatalf("stream paths after unregister = %v", got)
	}
}

// A burst of thousands of files (an npm install, an untar, a dev server writing
// continuously) costs one status run per tree window that saw events, however many
// events and batches it brings: onEvents triggers the tree debouncer once per key per
// batch, the debouncer fires a key once per window, and the scheduler runs one status
// per fire. The window is a manual clock and the batches go to onEvents directly, so
// the count does not depend on how fast the machine or fseventsd is.
func TestTreeBurstCostsOneStatusPerWindow(t *testing.T) {
	f := newFixture(t)
	cr := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	h := startHarness(t, "", Options{Runner: cr})
	clock := &manualClock{}
	h.store.treeDeb.setClock(clock.after)
	r, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.store.Refresh(context.Background(), r.ID); err != nil {
		t.Fatal(err)
	}
	before := cr.count("status")

	// 2000 files in 40 directories, delivered as FSEvents delivers a burst: batches
	// of about 32 events.
	var evs []fsevents.Event
	for i := range 2000 {
		d := filepath.Join(f.project, "node_modules", fmt.Sprintf("pkg%02d", i%40))
		if i < 40 {
			if err := os.MkdirAll(d, 0o755); err != nil {
				t.Fatal(err)
			}
			evs = append(evs, fsevents.Event{Path: d, Flags: fsevents.ItemCreated | fsevents.ItemIsDir})
		}
		p := filepath.Join(d, fmt.Sprintf("f%04d.js", i))
		writeFile(t, p, "x\n")
		evs = append(evs, fsevents.Event{Path: p, Flags: fsevents.ItemCreated | fsevents.ItemModified | fsevents.ItemIsFile})
	}
	for chunk := range slices.Chunk(evs, 32) {
		h.store.onEvents(chunk)
	}
	if n := clock.fire(); n != 1 {
		t.Fatalf("%d tree timers armed by the burst, want 1", n)
	}
	h.waitFor("untracked node_modules", worktreeUpdated(f.project, func(w Worktree) bool { return w.Status.Untracked == 2000 }))
	if runs := cr.count("status") - before; runs != 1 {
		t.Fatalf("%d status runs for a burst in one window, want 1", runs)
	}

	// A writer that keeps going: three windows with events, three runs.
	before = cr.count("status")
	for w := range 3 {
		for chunk := range slices.Chunk(evs[w*500:(w+1)*500], 32) {
			h.store.onEvents(chunk)
		}
		if n := clock.fire(); n != 1 {
			t.Fatalf("window %d: %d tree timers armed, want 1", w, n)
		}
		eventually(t, fmt.Sprintf("status run for window %d", w), 10*time.Second, func() bool { return cr.count("status")-before == w+1 })
	}
	if n := clock.fire(); n != 0 {
		t.Fatalf("%d tree timers armed with no events", n)
	}
	if runs := cr.count("status") - before; runs != 3 {
		t.Fatalf("%d status runs for three windows, want 3", runs)
	}
}

// `git init` in a project without git is seen through the stream, without the poll.
func TestStreamSeesGitInit(t *testing.T) {
	dir := newPlainDir(t)
	h := startHarness(t, "", Options{})
	r, err := h.store.Register(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	h.waitStreamRunning("the plain project", func(p []string) bool { return slices.Contains(p, dir) })
	git(t, dir, "init", "-q", "-b", "main")
	h.fsChanged()
	h.waitFor("git project", func(ev Event) bool {
		u, ok := ev.(ProjectUpdated)
		return ok && u.Project.ID == r.ID && u.Project.Git
	})
}

func TestResolveMissing(t *testing.T) {
	tmp := t.TempDir() // /var/folders/... on macOS, a symlink to /private/var/...
	real, err := filepath.EvalSymlinks(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if got := resolveMissing(tmp); got != real {
		t.Errorf("resolveMissing(%q) = %q, want %q", tmp, got, real)
	}
	if got, want := resolveMissing(filepath.Join(tmp, "a", "b")), filepath.Join(real, "a", "b"); got != want {
		t.Errorf("resolveMissing(missing) = %q, want %q", got, want)
	}
}

// A real FSEvents stream reports a missing project's directory coming back, so it
// reconciles at once rather than at the next poll (the harness never polls): moved
// away and back, deleted and cloned again, or its parent moved away and back.
func TestFSEventsMissingProjectReturn(t *testing.T) {
	requireFSEvents(t)
	tests := []struct {
		name string
		// away takes the project at dir away; back brings it back.
		away, back func(t *testing.T, f fixture, dir string)
	}{
		{
			name: "moved back",
			away: func(t *testing.T, _ fixture, dir string) { mustRename(t, dir, dir+"-moved") },
			back: func(t *testing.T, _ fixture, dir string) { mustRename(t, dir+"-moved", dir) },
		},
		{
			name: "cloned again",
			away: func(t *testing.T, _ fixture, dir string) {
				if err := os.RemoveAll(dir); err != nil {
					t.Fatal(err)
				}
			},
			back: func(t *testing.T, f fixture, dir string) { git(t, f.base, "clone", "-q", f.origin, dir) },
		},
		{
			name: "parent moved back",
			away: func(t *testing.T, _ fixture, dir string) {
				mustRename(t, filepath.Dir(dir), filepath.Dir(dir)+"-moved")
			},
			back: func(t *testing.T, _ fixture, dir string) {
				mustRename(t, filepath.Dir(dir)+"-moved", filepath.Dir(dir))
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			// The project one level down, so moving its parent moves nothing else.
			dir := filepath.Join(f.base, "parent", "proj")
			if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
				t.Fatal(err)
			}
			mustRename(t, f.project, dir)
			wtRoot := filepath.Join(f.base, "wt")
			if err := os.MkdirAll(wtRoot, 0o755); err != nil {
				t.Fatal(err)
			}
			rec := &streamRecorder{}
			h := startHarness(t, "", Options{WorktreeRoot: wtRoot, streams: rec.source})
			r, err := h.store.Register(context.Background(), dir)
			if err != nil {
				t.Fatal(err)
			}
			rec.waitRunning(t, "the project", func(p []string) bool { return slices.Contains(p, dir) })
			rec.catchUp(t, filepath.Join(dir, ".git"))
			// A move or a clone cannot be made again, so these wait. The error needs dir gone and
			// the recovery dir back, so no late event can bring either before its step; that the
			// recovery came from the return's own event, and not a late one from before, is checked.
			mark := rec.mark()
			tt.away(t, f, dir)
			waitAround(t, h, rec, mark, dir, "project error", func(ev Event) bool {
				u, ok := ev.(ProjectUpdated)
				return ok && u.Project.ID == r.ID && u.Project.Error != ""
			})
			rec.waitRunning(t, "the missing project", func(p []string) bool { return slices.Contains(p, dir) })
			// FSEvents reports a root's directory above it moving (WatchRoot), then takes a moment
			// to watch the path again, and a return within that moment is never reported. An event
			// delivered after the report comes once it watches.
			rec.catchUp(t, wtRoot)
			// The away step's events (two can come in a row) can leave a reconcile in its debounce window
			// or running: made after the return, it would find the folder back before the return's event
			// came. Once it has run, a recovery needs an event after this.
			h.settle()
			mark = rec.mark()
			tt.back(t, f, dir)
			waitAround(t, h, rec, mark, dir, "project recovered", func(ev Event) bool {
				u, ok := ev.(ProjectUpdated)
				return ok && u.Project.ID == r.ID && u.Project.Error == "" && len(u.Project.Worktrees) == 1
			})
			if !rec.deliveredSince(mark, around(dir)) {
				t.Fatalf("the project recovered with no event at %s since it came back: a late event from before stood in for the return's", dir)
			}
		})
	}
}

// around matches a path at dir, inside it, or above it.
func around(dir string) func(string) bool {
	return func(p string) bool {
		return p == dir || strings.HasPrefix(p, dir+"/") || strings.HasPrefix(dir, p+"/")
	}
}

// waitAround waits up to lateMost for an event of the store's that pred matches, after a
// change at dir that the test cannot make again. Its failure says whether fseventsd delivered
// an event around dir since mark.
func waitAround(t *testing.T, h *harness, rec *streamRecorder, mark int, dir, what string, pred func(Event) bool) {
	t.Helper()
	deadline := time.After(lateMost)
	for {
		select {
		case ev := <-h.sub.C():
			if pred(ev) {
				return
			}
		case <-deadline:
			if rec.deliveredSince(mark, around(dir)) {
				t.Fatalf("no %s in %v, though FSEvents delivered an event at %s", what, lateMost, dir)
			}
			t.Fatalf("no %s in %v, and no event at %s: %s", what, lateMost, dir, eventLost)
		}
	}
}

func mustRename(t *testing.T, from, to string) {
	t.Helper()
	if err := os.Rename(from, to); err != nil {
		t.Fatal(err)
	}
}
