package thread

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/fsnotify/fsnotify"
)

// openFDs counts this process's open file descriptors (names only: stat of a
// /dev/fd entry fails on macOS for kqueue and other non-file descriptors).
func openFDs(t *testing.T) int {
	t.Helper()
	d, err := os.Open("/dev/fd")
	if err != nil {
		t.Skipf("no /dev/fd: %v", err)
	}
	defer func() { _ = d.Close() }()
	names, err := d.Readdirnames(-1)
	if err != nil {
		t.Skipf("no /dev/fd: %v", err)
	}
	return len(names)
}

// waitFDs waits until at most limit more file descriptors are open than before, and returns how
// many are. fsnotify's reader closes Events, which is all a tailer's close can wait for, and its
// kqueue and pipe just after.
func waitFDs(t *testing.T, before, limit int) int {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		grew := openFDs(t) - before
		if grew <= limit || time.Now().After(deadline) {
			return grew
		}
		time.Sleep(time.Millisecond)
	}
}

// mkdirs makes n empty folders named <prefix><i> under dir.
func mkdirs(t *testing.T, dir, prefix string, n int) {
	t.Helper()
	for i := range n {
		if err := os.MkdirAll(filepath.Join(dir, fmt.Sprintf("%s%d", prefix, i)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

// oldTranscripts writes n other conversations' transcripts into dir.
func oldTranscripts(t *testing.T, dir string, n int) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := range n {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("old-%d.jsonl", i)), []byte("{}\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// watchList is what the tailer's watcher watches, sorted, and checks that the
// tailer's own record agrees.
func watchList(t *testing.T, tl *tailer) []string {
	t.Helper()
	got := tl.w.WatchList()
	slices.Sort(got)
	if mine := slices.Sorted(maps.Keys(tl.watched)); !slices.Equal(mine, got) {
		t.Fatalf("tailer records %v watched, the watcher %v", mine, got)
	}
	return got
}

// nextEvent waits for the watcher's next event on path and hands it to forget, as the
// runner does; events on other paths are passed to forget and skipped.
func nextEvent(t *testing.T, tl *tailer, path string, op fsnotify.Op) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-tl.events():
			tl.forget(ev)
			if ev.Name == path && ev.Has(op) {
				return
			}
		case <-deadline:
			t.Fatalf("no %v event on %s", op, path)
		}
	}
}

// A live thread's tailer watches its transcript file and nothing else: never Claude's
// projects root (one folder per working directory ever used) or the project folder (one
// transcript per conversation), which kqueue would open an fd for each entry of.
func TestTailerWatchesOnlyItsTranscript(t *testing.T) {
	dir := t.TempDir()
	paths := ClaudePaths{Dir: filepath.Join(dir, "claude")}
	mkdirs(t, filepath.Join(paths.Dir, "projects"), "-other-project-", 200)
	cwd := filepath.Join(dir, "wt")
	if err := os.MkdirAll(cwd, 0o755); err != nil {
		t.Fatal(err)
	}

	before := openFDs(t)
	tl := newTailer(paths, cwd)
	if tl.w == nil {
		t.Skip("fsnotify is unavailable: the tailer only polls")
	}
	closed := false
	defer func() {
		if !closed {
			tl.close()
		}
	}()
	tl.follow("abc", false)

	// The project folder is not there yet (Claude makes it with the first message).
	if lines, found := tl.poll(); found || len(lines) != 0 {
		t.Fatalf("poll before the folder exists = %q, %v", lines, found)
	}
	if got := watchList(t, tl); len(got) != 0 {
		t.Fatalf("watching %v before the transcript exists", got)
	}

	// It appears after the tailer started, beside 50 other conversations.
	pdir := paths.projectDir(cwd)
	oldTranscripts(t, pdir, 50)
	transcript := filepath.Join(pdir, "abc.jsonl")
	appendLines(t, transcript, `{"a":1}`)
	if lines, found := tl.poll(); !found || len(lines) != 1 {
		t.Fatalf("poll after the transcript appeared = %q, %v", lines, found)
	}
	if got := watchList(t, tl); !slices.Equal(got, []string{transcript}) {
		t.Fatalf("watching %v, want only the transcript", got)
	}
	// The watcher's kqueue and its close pipe, the transcript's read fd and its watch fd:
	// a constant, not one per folder under projects/ or per transcript beside it.
	if grew := openFDs(t) - before; grew > 6 {
		t.Errorf("the tailer holds %d more fds; want at most 6", grew)
	}

	// An append wakes the runner.
	appendLines(t, transcript, `{"b":2}`)
	nextEvent(t, tl, transcript, fsnotify.Write)
	if lines, _ := tl.poll(); len(lines) != 1 || string(lines[0]) != `{"b":2}` {
		t.Fatalf("poll after the append = %q", lines)
	}

	// /clear: a new session id. The old file is no longer watched; the new one is once
	// a poll finds it.
	tl.follow("def", false)
	if got := watchList(t, tl); len(got) != 0 {
		t.Fatalf("after follow: watching %v", got)
	}
	cleared := filepath.Join(pdir, "def.jsonl")
	appendLines(t, cleared, `{"c":3}`)
	if _, found := tl.poll(); !found {
		t.Fatal("the new session's transcript was not found")
	}
	if got := watchList(t, tl); !slices.Equal(got, []string{cleared}) {
		t.Fatalf("after /clear: watching %v, want %s", got, cleared)
	}

	// set_cwd moved it to another worktree's folder.
	wt2 := filepath.Join(dir, "wt2")
	if err := os.MkdirAll(wt2, 0o755); err != nil {
		t.Fatal(err)
	}
	moved := filepath.Join(paths.projectDir(wt2), "def.jsonl")
	if err := os.MkdirAll(filepath.Dir(moved), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(cleared, moved); err != nil {
		t.Fatal(err)
	}
	// Taken before the move is followed, as the runner takes it: following closes the old
	// file's fds and opens the new one's under the same numbers, and an event still on its
	// way inside fsnotify would then drop the new watch.
	nextEvent(t, tl, cleared, fsnotify.Rename)
	tl.relocated(wt2)
	appendLines(t, moved, `{"d":4}`)
	if lines, _ := tl.poll(); len(lines) != 1 || string(lines[0]) != `{"d":4}` {
		t.Fatalf("poll after the move = %q", lines)
	}
	if got := watchList(t, tl); !slices.Equal(got, []string{moved}) {
		t.Fatalf("after the move: watching %v, want %s", got, moved)
	}

	// Removed while followed: fsnotify drops the watch. Made again and followed again,
	// it is watched again.
	if err := os.Remove(moved); err != nil {
		t.Fatal(err)
	}
	nextEvent(t, tl, moved, fsnotify.Remove)
	if got := slices.Sorted(maps.Keys(tl.watched)); len(got) != 0 {
		t.Fatalf("still recorded as watched after its removal: %v", got)
	}
	appendLines(t, moved, `{"e":5}`)
	tl.follow("other", false)
	tl.follow("def", false)
	if _, found := tl.poll(); !found {
		t.Fatal("the re-created transcript was not found")
	}
	if got := watchList(t, tl); !slices.Equal(got, []string{moved}) {
		t.Fatalf("after re-creation: watching %v, want %s", got, moved)
	}

	// close leaves nothing open and returns once the watcher's reader ended.
	closed = true
	tl.close()
	select {
	case _, ok := <-tl.w.Events:
		if ok {
			t.Error("an event was left after close")
		}
	default:
		t.Error("close returned before the watcher's reader ended")
	}
	if grew := waitFDs(t, before, 0); grew > 0 {
		t.Errorf("%d fds left open after close", grew)
	}
}

// watchRecorder stands in for the tailer's watch hooks: like fsnotify, it watches only
// a path that exists (a directory too, which the tests then see).
type watchRecorder struct{ watched map[string]bool }

func recordWatches(u *threadUsage) *watchRecorder {
	w := &watchRecorder{watched: map[string]bool{}}
	u.watchFile = func(p string) {
		if _, err := os.Stat(p); err == nil {
			w.watched[p] = true
		}
	}
	u.unwatchFile = func(p string) { delete(w.watched, p) }
	return w
}

func (w *watchRecorder) list() []string { return slices.Sorted(maps.Keys(w.watched)) }

// A subagent run's own file is watched while the run is open, never its subagents/
// directory.
func TestRunWatchesItsFile(t *testing.T) {
	t.Parallel()
	c := runLines(t)
	tests := []struct {
		name string
		run  func(t *testing.T, fx *runFixture, w *watchRecorder)
	}{
		{"watched once its file exists, until it closes", func(t *testing.T, fx *runFixture, w *watchRecorder) {
			fx.parent(spawnFg(c, "T1"))
			fx.meta("A1", "T1", 1, "foreground") // the meta comes before the run's .jsonl
			fx.u.poll()
			fx.wantRun("A1", true, 0)
			if got := w.list(); len(got) != 0 {
				t.Fatalf("watching %v before the run's file exists", got)
			}
			fx.agent("A1", 1)
			fx.u.poll()
			a1 := filepath.Join(fx.sub, "agent-A1.jsonl")
			if got := w.list(); !slices.Equal(got, []string{a1}) {
				t.Fatalf("watching %v, want %s", got, a1)
			}
			fx.parent(completed(c, "T1", "A1"))
			fx.wantRun("A1", false, 1)
			if got := w.list(); len(got) != 0 {
				t.Fatalf("still watching %v after the run closed", got)
			}
		}},
		{"closeAll unwatches the open runs", func(t *testing.T, fx *runFixture, w *watchRecorder) {
			fx.meta("A2", "T2", 1, "background")
			fx.agent("A2", 1)
			fx.parent(spawnBg(c, "T2"), launched(c, "T2", "A2"))
			fx.u.poll()
			if got := w.list(); len(got) != 1 {
				t.Fatalf("watching %v, want the open run", got)
			}
			fx.u.closeAll()
			if got := w.list(); len(got) != 0 {
				t.Fatalf("still watching %v after closeAll", got)
			}
		}},
		{"a rescan watches only the runs still open", func(t *testing.T, fx *runFixture, _ *watchRecorder) {
			fx.meta("A1", "T1", 1, "foreground")
			fx.agent("A1", 1)
			fx.meta("A2", "T2", 1, "background")
			fx.agent("A2", 1)
			appendLines(t, fx.parentPath(), fx.ticked([]string{
				spawnFg(c, "T1"), completed(c, "T1", "A1"),
				spawnBg(c, "T2"), launched(c, "T2", "A2"),
			})...)
			u := fx.fresh()
			w := recordWatches(u)
			f := u.file(fixtureCID, fx.parentPath())
			if err := scanLines(fx.parentPath(), 0, func(l []byte) { u.transcriptLine(f, l) }); err != nil {
				t.Fatal(err)
			}
			u.settle()
			if got := w.list(); len(got) != 0 {
				t.Fatalf("the rescan itself watched %v", got)
			}
			u.poll()
			if want := []string{filepath.Join(fx.sub, "agent-A2.jsonl")}; !slices.Equal(w.list(), want) {
				t.Fatalf("watching %v, want %v", w.list(), want)
			}
		}},
		{"no hooks", func(t *testing.T, fx *runFixture, _ *watchRecorder) {
			fx.u.watchFile, fx.u.unwatchFile = nil, nil
			fx.meta("A1", "T1", 1, "foreground")
			fx.agent("A1", 1)
			fx.parent(spawnFg(c, "T1"))
			fx.wantRun("A1", true, 1)
			fx.parent(completed(c, "T1", "A1"))
			fx.u.closeAll()
		}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			fx := newRunFixture(t)
			w := recordWatches(fx.u)
			tc.run(t, fx, w)
		})
	}
}

// N live threads in one checkout whose Claude project folder holds many earlier
// conversations cost a few fds each, not one per transcript in that folder, and give
// them back when they close.
func TestThreadsInOneFolderCostFewFDs(t *testing.T) {
	e := newEnv(t)
	mkdirs(t, filepath.Join(e.paths.Dir, "projects"), "-other-project-", 200)
	oldTranscripts(t, e.paths.projectDir(e.wt), 100)

	// One thread first, so the store's own lazily opened fds (database connections and
	// the like) are open before the baseline.
	warm := e.connected(CreateOptions{Name: "warm"})
	if err := e.m.Close(e.ctx(), warm.ID); err != nil {
		t.Fatal(err)
	}
	before := openFDs(t)

	const n = 4
	var ids []string
	for i := range n {
		s := e.connected(CreateOptions{Name: fmt.Sprintf("t%d", i)})
		cid := argOf(e.spec(s.ID).Argv, "--session-id")
		e.writeTranscript(cid, userLine("hi"))
		e.waitFor(s.ID, "transcript discovered", func(s Thread) bool { return s.ClaudeSessionID == cid })
		ids = append(ids, s.ID)
	}
	// Each: Claude's pipes, the tailer's watcher (kqueue and its close pipe), its
	// transcript's read and watch fds. Watching the folder would add 100+ each.
	live := openFDs(t) - before
	if live > n*15 {
		t.Errorf("%d live threads hold %d more fds; want at most %d", n, live, n*15)
	}
	for _, id := range ids {
		if err := e.m.Close(e.ctx(), id); err != nil {
			t.Fatal(err)
		}
	}
	if left := waitFDs(t, before, 3); left > 3 {
		t.Errorf("%d more fds open after the threads closed (%d while live)", left, live)
	}
}

// A first turn that ends before the tick finds its transcript is read at turn end: its
// usage is folded at once, and only once.
func TestTurnEndReadsANewTranscript(t *testing.T) {
	t.Parallel()
	e := newEnv(t, func(o *Options) { o.Tick = time.Hour })
	s := e.connected(CreateOptions{Name: "driver"})
	cid := argOf(e.spec(s.ID).Argv, "--session-id")
	c := usageLines(t)
	e.writeTranscript(cid, userLine("hi"), c[1])
	if _, err := e.m.Send(e.ctx(), s.ID, Message{Text: "hi"}); err != nil {
		t.Fatal(err)
	}
	got := e.waitFor(s.ID, "usage", func(s Thread) bool { return totalRequests(s.Usage) > 0 })
	if got.ClaudeSessionID != cid || totalRequests(got.Usage) != 1 || got.Usage[0].Output != 199 {
		t.Errorf("session %q, usage %+v; want %s with one request", got.ClaudeSessionID, got.Usage, cid)
	}
}
