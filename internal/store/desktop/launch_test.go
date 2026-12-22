package desktop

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
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// fakeRunner records commands by the base name of their binary and runs nothing.
type fakeRunner struct {
	reply map[string]operation.Result
	block map[string]chan struct{} // a command with one ends once it is closed, or is killed

	mu    sync.Mutex
	calls []operation.Cmd
}

func (f *fakeRunner) Run(ctx context.Context, c operation.Cmd) operation.Result {
	name := filepath.Base(c.Name)
	f.mu.Lock()
	f.calls = append(f.calls, c)
	res, ch := f.reply[name], f.block[name]
	f.mu.Unlock()
	if ch != nil {
		select {
		case <-ch:
		case <-ctx.Done():
			return operation.Result{ExitCode: -1, Err: ctx.Err()}
		}
	}
	return res
}

func (f *fakeRunner) called(name string) []operation.Cmd {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []operation.Cmd
	for _, c := range f.calls {
		if filepath.Base(c.Name) == name {
			out = append(out, c)
		}
	}
	return out
}

// world is a home with a registered worktree a (holding README) and a desktop store.
type world struct {
	home, a  string
	runner   *fakeRunner
	projects *projecttest.Fake
	journal  *operation.Journal
	sub      *bus.Subscription[operation.Event]
	m        *Manager
	editor   string // the setting
}

func newWorld(t *testing.T, fr *fakeRunner) *world {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	w := &world{home: home, a: filepath.Join(home, "a"), runner: fr, editor: "zed"}
	if err := os.Mkdir(w.a, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(w.a, "README"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	b := bus.New()
	w.projects = projecttest.New(b)
	w.projects.Put(project.Project{ID: "ra", Path: w.a, Name: "a", Worktrees: []project.Worktree{{ProjectID: "ra", Path: w.a, Branch: "main", IsMain: true}}})
	w.journal = operation.NewJournal(b, nil)
	w.sub = bus.Subscribe[operation.Event](b, 256)
	w.m = New(Options{Journal: w.journal, Projects: w.projects, Runner: fr, Root: home, Editor: func() string { return w.editor }})
	w.m.opts.editorEnv = &editorEnv{
		getenv:   func(string) string { return "" },
		lookPath: func(n string) (string, error) { return "/opt/bin/" + n, nil },
	}
	t.Cleanup(func() { _ = w.m.Close(); w.sub.Close() })
	return w
}

func (w *world) next(t *testing.T) operation.Event {
	t.Helper()
	select {
	case ev := <-w.sub.C():
		return ev
	case <-time.After(5 * time.Second):
		t.Fatal("no event")
		return operation.Event{}
	}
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
	if !op.OK() || op.Summary != summary {
		t.Errorf("%s: ok=%v summary=%q, want %q\n%s", op.Title, op.OK(), op.Summary, summary, op.Output)
	}
}

func TestLaunches(t *testing.T) {
	w := newWorld(t, &fakeRunner{})
	readme := filepath.Join(w.a, "README")
	tests := []struct {
		name           string
		editor         string
		run            func() (operation.Op, error)
		title, summary string
		argv           []string
	}{
		{"reveal a folder", "", func() (operation.Op, error) { return w.m.Reveal(t.Context(), OpenOptions{Dir: w.a}) },
			"Open a in Finder", "opened " + w.a + " in Finder", []string{"/usr/bin/open", "-R", w.a}},
		{"reveal a file", "", func() (operation.Op, error) { return w.m.Reveal(t.Context(), OpenOptions{Dir: w.a, File: "README"}) },
			"Open README in Finder", "opened " + readme + " in Finder", []string{"/usr/bin/open", "-R", readme}},
		{"a folder in the editor", "zed", func() (operation.Op, error) { return w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a}) },
			"Open a in editor", "opened a in zed", []string{"/opt/bin/zed", w.a}},
		{"the setting is read on every open", "open -a 'Visual Studio Code'", func() (operation.Op, error) { return w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a}) },
			"Open a in editor", "opened a in Visual Studio Code", []string{"/opt/bin/open", "-a", "Visual Studio Code", w.a}},
		{"a file at a line", "code", func() (operation.Op, error) {
			return w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a, File: readme, Line: 7})
		}, "Open README in editor", "opened README in code", []string{"/opt/bin/code", "-g", readme + ":7"}},
		{"a file at a line the editor cannot take", "idea", func() (operation.Op, error) {
			return w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a, File: "README", Line: 7})
		}, "Open README in editor", "opened README in idea", []string{"/opt/bin/idea", readme}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w.editor = tt.editor
			op := mustOp(t)(tt.run())
			wantOK(t, op, tt.summary)
			if op.Title != tt.title || op.WorktreePath != w.a || op.ProjectID != "ra" || op.Branch != "main" {
				t.Errorf("op = %+v, want title %q in project ra on main", op, tt.title)
			}
			last := w.runner.calls[len(w.runner.calls)-1]
			if got := append([]string{last.Name}, last.Args...); !slices.Equal(got, tt.argv) || last.Dir != w.a {
				t.Errorf("ran %q in %s, want %q in %s", got, last.Dir, tt.argv, w.a)
			}
		})
	}

	t.Run("a URL", func(t *testing.T) {
		const url = "https://github.com/me/a/pull/1"
		op := mustOp(t)(w.m.OpenURL(t.Context(), " "+url+" "))
		wantOK(t, op, "opened "+url)
		if op.WorktreePath != "" || op.ProjectID != "" || op.URL != url {
			t.Errorf("op = %+v", op)
		}
		if last := w.runner.calls[len(w.runner.calls)-1]; !slices.Equal(last.Args, []string{url}) || last.Dir != "/" {
			t.Errorf("ran %+v", last)
		}
	})
	if got := len(w.runner.called("git")); got != 0 {
		t.Errorf("launches ran git %d times", got)
	}
}

// What may not be opened is refused before anything runs or is recorded.
func TestLaunchRefusals(t *testing.T) {
	w := newWorld(t, &fakeRunner{})
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(w.a, "out")); err != nil {
		t.Fatal(err)
	}
	for _, o := range []OpenOptions{
		{}, {Dir: "relative"}, {Dir: filepath.Join(w.a, "missing")}, {Dir: filepath.Join(w.a, "README")},
		{Dir: w.a, File: "../../outside"}, {Dir: w.a, File: "/etc/hosts"}, {Dir: w.a, File: "out"},
	} {
		if _, err := w.m.Reveal(t.Context(), o); !errors.Is(err, operation.ErrInvalidArgument) {
			t.Errorf("Reveal(%+v) err = %v, want ErrInvalidArgument", o, err)
		}
		if _, err := w.m.OpenEditor(t.Context(), o); !errors.Is(err, operation.ErrInvalidArgument) {
			t.Errorf("OpenEditor(%+v) err = %v, want ErrInvalidArgument", o, err)
		}
	}
	for _, url := range []string{"", "file:///etc/passwd", "javascript:alert(1)", "github.com/x", "https://"} {
		if _, err := w.m.OpenURL(t.Context(), url); !errors.Is(err, operation.ErrInvalidArgument) {
			t.Errorf("OpenURL(%q) err = %v, want ErrInvalidArgument", url, err)
		}
		if err := w.m.OpenURLIn(t.Context(), operation.NewRun(w.runner, w.a), url); !errors.Is(err, operation.ErrInvalidArgument) {
			t.Errorf("OpenURLIn(%q) err = %v, want ErrInvalidArgument", url, err)
		}
	}
	w.editor = "code 'unterminated"
	if _, err := w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a}); !errors.Is(err, operation.ErrInvalidArgument) {
		t.Errorf("bad editor setting err = %v", err)
	}
	if n, ops := len(w.runner.calls), w.journal.Snapshot().Ops; n != 0 || len(ops) != 0 {
		t.Errorf("%d commands ran, ops = %+v", n, ops)
	}
}

// A launch that fails is a failed operation, not an error.
func TestFailedLaunch(t *testing.T) {
	notFound := errors.New(`exec: "code": executable file not found in $PATH`)
	w := newWorld(t, &fakeRunner{reply: map[string]operation.Result{
		"code": {ExitCode: -1, Err: notFound},
		"open": {ExitCode: 1, Combined: "The file does not exist.\n", Err: errors.New("exit status 1")},
	}})
	check := func(op operation.Op, title, summary string) {
		t.Helper()
		if op.OK() || op.Title != title || !strings.Contains(op.Summary, summary) {
			t.Errorf("op = %+v, want %q failed with %q", op, title, summary)
		}
	}
	w.editor = "code"
	check(mustOp(t)(w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a})), "Open a in editor", notFound.Error())
	check(mustOp(t)(w.m.Reveal(t.Context(), OpenOptions{Dir: w.a})), "Open a in Finder", "The file does not exist.")
	const url = "https://example.com/"
	op := mustOp(t)(w.m.OpenURL(t.Context(), url))
	check(op, "Open "+url, "The file does not exist.")
	if op.URL != url {
		t.Errorf("failed URL op lost its URL: %+v", op)
	}

	w.editor = ""
	w.m.opts.editorEnv.lookPath = func(string) (string, error) { return "", exec.ErrNotFound }
	check(mustOp(t)(w.m.OpenEditor(t.Context(), OpenOptions{Dir: w.a})), "Open a in editor", "no editor found")
}

// A URL opened in another operation is a command of that one, not an operation.
func TestOpenURLIn(t *testing.T) {
	w := newWorld(t, &fakeRunner{})
	if err := w.m.OpenURLIn(t.Context(), operation.NewRun(w.runner, w.a), "https://example.com/pull/1"); err != nil {
		t.Fatal(err)
	}
	if c := w.runner.calls; len(c) != 1 || c[0].String() != "open https://example.com/pull/1" || c[0].Dir != w.a {
		t.Errorf("ran %v", c)
	}
	if ops := w.journal.Snapshot().Ops; len(ops) != 0 {
		t.Errorf("ops = %+v, want none", ops)
	}
}

// With every Git worker held and more Git operations waiting, each kind of launch runs
// to its end. Both stores' operations come out as one sequence: IDs from one source,
// events in the order things happened, one history.
func TestLaunchesWhileGitIsFull(t *testing.T) {
	gate := make(chan struct{})
	release := sync.OnceFunc(func() { close(gate) })
	w := newWorld(t, &fakeRunner{})
	git := gitops.New(gitops.Options{Journal: w.journal, Projects: w.projects,
		Runner: &fakeRunner{block: map[string]chan struct{}{"git": gate}}})
	t.Cleanup(func() { release(); _ = git.Close() })

	var wg sync.WaitGroup
	fetch := func(dir string) {
		wg.Go(func() { _, _ = git.Fetch(context.Background(), gitops.FetchOptions{WorktreePath: dir}) })
	}
	var events []string
	record := func(n int) {
		t.Helper()
		for range n {
			ev := w.next(t)
			kind := map[operation.EventType]string{operation.Queued: "queued", operation.Started: "started", operation.Finished: "finished"}[ev.Type]
			events = append(events, ev.Op.ID+" "+ev.Op.Kind.String()+" "+kind)
		}
	}
	var dirs []string
	for i := range operation.DefaultWorkers {
		dir := filepath.Join(w.home, "repo", string(rune('0'+i)))
		if err := os.MkdirAll(filepath.Join(dir, ".git"), 0o755); err != nil {
			t.Fatal(err)
		}
		// A readable HEAD, or naming the branch would run git before the fetch is queued.
		if err := os.WriteFile(filepath.Join(dir, ".git", "HEAD"), []byte("ref: refs/heads/main\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		dirs = append(dirs, dir)
		fetch(dir)
		record(1)
	}
	fetch(dirs[0]) // one more behind the first
	record(1)

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	wantOK(t, mustOp(t)(w.m.Reveal(ctx, OpenOptions{Dir: dirs[0]})), "opened "+dirs[0]+" in Finder")
	wantOK(t, mustOp(t)(w.m.OpenEditor(ctx, OpenOptions{Dir: w.a})), "opened a in zed")
	wantOK(t, mustOp(t)(w.m.OpenURL(ctx, "https://example.com/")), "opened https://example.com/")
	record(6)
	if !git.Busy(dirs[0]) || git.Busy(w.a) {
		t.Errorf("Busy = %v where a fetch runs and %v where only an editor opened", git.Busy(dirs[0]), git.Busy(w.a))
	}
	var want []string
	for _, ev := range []struct {
		n     uint64
		event string
	}{
		{1, "fetch started"}, {2, "fetch started"}, {3, "fetch started"}, {4, "fetch started"}, {5, "fetch queued"},
		{6, "reveal started"}, {6, "reveal finished"}, {7, "open-editor started"}, {7, "open-editor finished"},
		{8, "open-url started"}, {8, "open-url finished"},
	} {
		want = append(want, w.journal.ID(ev.n)+" "+ev.event)
	}
	if !slices.Equal(events, want) {
		t.Errorf("events = %q\nwant %q", events, want)
	}
	var ids []string
	for _, op := range w.journal.Snapshot().Ops {
		ids = append(ids, op.ID)
	}
	want = nil
	for _, n := range []uint64{1, 2, 3, 4, 5, 8, 7, 6} {
		want = append(want, w.journal.ID(n))
	}
	if !slices.Equal(ids, want) {
		t.Errorf("snapshot = %v, want active oldest first, then finished newest first: %v", ids, want)
	}

	release()
	wg.Wait()
	// Every request ended once: the five fetches' remaining events hold no launch.
	events = nil
	record(6)
	for _, ev := range events {
		if !strings.Contains(ev, "fetch") {
			t.Errorf("a launch changed after it finished: %s", ev)
		}
	}
}

// Launches from one folder take turns. URLs have no folder in common: they run together.
func TestLaunchTurns(t *testing.T) {
	tests := []struct {
		name   string
		launch func(*world) (operation.Op, error)
		second operation.EventType
	}{
		{"one folder", func(w *world) (operation.Op, error) {
			return w.m.Reveal(context.Background(), OpenOptions{Dir: w.a})
		}, operation.Queued},
		{"URLs", func(w *world) (operation.Op, error) {
			return w.m.OpenURL(context.Background(), "https://example.com/")
		}, operation.Started},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gate := make(chan struct{})
			w := newWorld(t, &fakeRunner{block: map[string]chan struct{}{"open": gate}})
			var wg sync.WaitGroup
			for _, want := range []operation.EventType{operation.Started, tt.second} {
				wg.Go(func() { _, _ = tt.launch(w) })
				if ev := w.next(t); ev.Type != want {
					t.Errorf("event = %+v, want type %d", ev, want)
				}
			}
			close(gate)
			wg.Wait()
		})
	}
}

// Launches run on a bounded number of workers, and each request ends exactly once.
func TestLaunchesAreBounded(t *testing.T) {
	const n = operation.DefaultWorkers + 3
	gate := make(chan struct{})
	w := newWorld(t, &fakeRunner{block: map[string]chan struct{}{"open": gate}})
	results := make(chan string, n)
	for range n {
		go func() {
			op, _ := w.m.OpenURL(context.Background(), "https://example.com/")
			results <- op.ID
		}()
	}
	ended := map[string]int{}
	running, peak := 0, 0
	step := func() {
		ev := w.next(t)
		switch ev.Type {
		case operation.Started:
			running++
			peak = max(peak, running)
		case operation.Finished:
			running--
			ended[ev.Op.ID]++
		}
	}
	for range operation.DefaultWorkers {
		step()
	}
	close(gate)
	for range 2*n - operation.DefaultWorkers {
		step()
	}
	if peak != operation.DefaultWorkers {
		t.Errorf("%d launches ran at once, want %d", peak, operation.DefaultWorkers)
	}
	for range n {
		if id := <-results; ended[id] != 1 {
			t.Errorf("%s finished %d times", id, ended[id])
		}
	}
	if len(ended) != n {
		t.Errorf("%d launches finished, want %d", len(ended), n)
	}
}

// Closing with one launch running and one waiting ends both, once, and refuses the next.
func TestCloseWithLaunchInFlight(t *testing.T) {
	w := newWorld(t, &fakeRunner{block: map[string]chan struct{}{"open": make(chan struct{})}})
	results := make(chan operation.Op, 2)
	for _, want := range []operation.EventType{operation.Started, operation.Queued} {
		go func() {
			op, _ := w.m.Reveal(context.Background(), OpenOptions{Dir: w.a})
			results <- op
		}()
		if ev := w.next(t); ev.Type != want {
			t.Fatalf("event = %+v, want type %d", ev, want)
		}
	}
	_ = w.m.Close()
	for range 2 {
		if op := <-results; op.State != operation.StateFailed || op.Summary != "canceled: daemon is shutting down" {
			t.Errorf("op = %+v", op)
		}
	}
	for i, want := range []operation.EventType{operation.Finished, operation.Started, operation.Finished} {
		if ev := w.next(t); ev.Type != want {
			t.Errorf("event %d after Close = %+v, want type %d", i, ev, want)
		}
	}
	if _, err := w.m.Reveal(context.Background(), OpenOptions{Dir: w.a}); !errors.Is(err, operation.ErrClosed) {
		t.Errorf("Reveal after Close err = %v", err)
	}
	if n := len(w.sub.C()); n != 0 || len(w.journal.Snapshot().Ops) != 2 {
		t.Errorf("%d more events, snapshot %+v", n, w.journal.Snapshot().Ops)
	}
}
