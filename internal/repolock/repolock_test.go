package repolock

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// repos is an origin, a clone of it with a linked worktree and a submodule, and a second
// clone. No test changes them.
type repos struct{ main, linked, submodule, clone, bare, plain string }

var r repos

func TestMain(m *testing.M) {
	root, err := os.MkdirTemp("", "repolock")
	if err == nil {
		r, err = makeRepos(root)
	}
	code := 1
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	} else {
		code = m.Run()
	}
	_ = os.RemoveAll(root)
	os.Exit(code)
}

func makeRepos(root string) (repos, error) {
	r := repos{
		main: filepath.Join(root, "main"), linked: filepath.Join(root, "linked"), clone: filepath.Join(root, "clone"),
		bare: filepath.Join(root, "origin.git"), plain: filepath.Join(root, "plain"),
	}
	r.submodule = filepath.Join(r.main, "module")
	for _, args := range [][]string{
		{root, "init", "-q", "--bare", "-b", "main", r.bare},
		{root, "init", "-q", "-b", "main", r.main},
		{r.main, "commit", "-q", "--allow-empty", "-m", "initial"},
		{r.main, "remote", "add", "origin", r.bare},
		{r.main, "push", "-q", "origin", "main"},
		{root, "clone", "-q", r.bare, r.clone},
		{r.main, "worktree", "add", "-q", "-b", "feature", r.linked},
		{r.main, "submodule", "add", "-q", r.bare, "module"},
	} {
		cmd := exec.Command("git", append([]string{"-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always"}, args[1:]...)...)
		cmd.Dir = args[0]
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			return r, fmt.Errorf("git %v: %w\n%s", args[1:], err, out)
		}
	}
	return r, errors.Join(
		os.MkdirAll(filepath.Join(r.linked, "deep", "er"), 0o755),
		os.Mkdir(r.plain, 0o755),
		os.Symlink(filepath.Join(r.linked, "deep"), filepath.Join(r.plain, "link")),
	)
}

func TestIdentify(t *testing.T) {
	main, ok := identify(r.main)
	if !ok {
		t.Fatal("the main checkout is in no repository")
	}
	tests := []struct {
		name, dir string
		same, ok  bool
	}{
		{"its .git", filepath.Join(r.main, ".git"), true, true},
		{"the linked worktree", r.linked, true, true},
		{"a directory in it", filepath.Join(r.linked, "deep", "er"), true, true},
		{"a symlink into it", filepath.Join(r.plain, "link"), true, true},
		{"a submodule", r.submodule, false, true},
		{"another clone of the same origin", r.clone, false, true},
		{"the bare origin", r.bare, false, true},
		{"a directory in no repository", r.plain, false, false},
		{"a path that does not exist", filepath.Join(r.plain, "gone"), false, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			id, ok := identify(tt.dir)
			if ok != tt.ok || ok && (id == main) != tt.same {
				t.Fatalf("identify(%s) = %v, %v; main is %v", tt.dir, id, ok, main)
			}
		})
	}
}

// held is a Do in progress: do returns once it has its turn, and it has it until release.
type held struct {
	in   chan struct{} // closed when fn runs
	let  chan struct{} // fn returns when closed
	done chan error    // Do's result
}

func start(ctx context.Context, l *Locks, dir string, p Part) *held {
	h := &held{in: make(chan struct{}), let: make(chan struct{}), done: make(chan error, 1)}
	go func() {
		h.done <- l.Do(ctx, dir, p, func(context.Context) error {
			close(h.in)
			<-h.let
			return nil
		})
	}()
	return h
}

// next returns what comes on ch. Nothing here takes any time, so a job whose turn does not
// come fails the test at once rather than hang it. (repolocktest has this for other packages,
// and imports this one.)
func next[T any](t *testing.T, ch <-chan T, what string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(10 * time.Second):
		t.Fatalf("%s: nothing after 10 s", what)
		panic("unreachable")
	}
}

func (h *held) running() bool {
	select {
	case <-h.in:
		return true
	default:
		return false
	}
}

func (h *held) end(t *testing.T) {
	t.Helper()
	close(h.let)
	if err := next(t, h.done, "a job's end"); err != nil {
		t.Fatal(err)
	}
}

// waits makes l send on the returned channel whenever a job starts to wait.
func waits(l *Locks) <-chan Part {
	ch := make(chan Part, 16)
	l.OnWait = func(_ string, p Part) { ch <- p }
	return ch
}

func TestTurns(t *testing.T) {
	tests := []struct {
		name         string
		dir1, dir2   string
		part1, part2 Part
		wait         bool
	}{
		{"fetches of a linked pair", r.main, r.linked, RemoteRefs, RemoteRefs, true},
		{"a fetch and a fetch of one branch", r.main, r.linked, RemoteRefs, RemoteRef("origin", "main"), true},
		{"a fetch of one branch and a fetch", r.main, r.linked, RemoteRef("origin", "main"), RemoteRefs, true},
		{"fetches of one branch", r.main, r.linked, RemoteRef("origin", "main"), RemoteRef("origin", "main"), true},
		{"config writes of a linked pair", r.linked, r.main, Config, Config, true},
		{"fetches of two branches", r.main, r.linked, RemoteRef("origin", "a"), RemoteRef("origin", "ab"), false},
		{"a config write during a fetch", r.main, r.linked, RemoteRefs, Config, false},
		{"a fetch of another clone", r.main, r.clone, RemoteRefs, RemoteRefs, false},
		{"a submodule's fetch", r.main, r.submodule, RemoteRefs, RemoteRefs, false},
		{"outside every repository", r.plain, r.plain, RemoteRefs, RemoteRefs, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			l := New()
			waiting := waits(l)
			first := start(t.Context(), l, tt.dir1, tt.part1)
			next(t, first.in, "the first's turn")
			second := start(t.Context(), l, tt.dir2, tt.part2)
			select {
			case <-waiting:
				if !tt.wait {
					t.Fatal("it waits")
				}
				if second.running() {
					t.Fatal("it waits and runs")
				}
				first.end(t)
				next(t, second.in, "the second's turn")
				second.end(t)
			case <-second.in:
				if tt.wait {
					t.Fatal("it does not wait")
				}
				second.end(t)
				first.end(t)
			}
			if len(l.claims) != 0 {
				t.Errorf("claims left: %v", l.claims)
			}
		})
	}
}

// Turns go in the order they were asked for, whatever could have been squeezed in.
func TestTurnsInOrder(t *testing.T) {
	l := New()
	waiting := waits(l)
	var jobs []*held
	for _, p := range []Part{RemoteRef("origin", "a"), RemoteRefs, RemoteRef("origin", "b"), RemoteRef("origin", "c")} {
		jobs = append(jobs, start(t.Context(), l, r.main, p))
		if len(jobs) == 1 {
			next(t, jobs[0].in, "the first's turn")
		} else {
			next(t, waiting, "a wait")
		}
	}
	jobs[0].end(t)
	next(t, jobs[1].in, "the second's turn")
	if jobs[2].running() || jobs[3].running() {
		t.Fatal("a fetch of one branch overtook the fetch ahead of it")
	}
	jobs[1].end(t)
	next(t, jobs[2].in, "the third's turn") // the two branches at once
	next(t, jobs[3].in, "the fourth's turn")
	jobs[2].end(t)
	jobs[3].end(t)
}

// Whoever stops waiting ran nothing, says so, and is in nobody's way.
func TestStopWaiting(t *testing.T) {
	l := New()
	waiting := waits(l)
	first := start(t.Context(), l, r.main, RemoteRef("origin", "a"))
	next(t, first.in, "the first's turn")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	second := start(ctx, l, r.linked, RemoteRefs)
	next(t, waiting, "a wait")
	cancel()
	if err := next(t, second.done, "the second's end"); !errors.Is(err, ErrNoTurn) || !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want ErrNoTurn and Canceled", err)
	}
	if second.running() {
		t.Fatal("it ran")
	}
	third := start(t.Context(), l, r.linked, RemoteRef("origin", "b")) // behind second only
	next(t, third.in, "the third's turn")
	third.end(t)
	first.end(t)
}

// Work in the background ends when someone has to wait for it, and only then.
func TestGivesWay(t *testing.T) {
	background := func(l *Locks, dir string, p Part) (running <-chan struct{}, done <-chan error) {
		in, out := make(chan struct{}), make(chan error, 1)
		go func() {
			out <- l.DoBackground(context.Background(), dir, p, func(ctx context.Context) error {
				close(in)
				<-ctx.Done()
				return fmt.Errorf("signal: terminated (%w)", context.Cause(ctx))
			})
		}()
		return in, out
	}
	going := func(done <-chan error) bool {
		select {
		case <-done:
			return false
		default:
			return true
		}
	}
	t.Run("while it runs", func(t *testing.T) {
		l := New()
		waiting := waits(l)
		running, done := background(l, r.main, RemoteRefs)
		next(t, running, "the background's turn")

		other := start(t.Context(), l, r.linked, Config) // no clash
		next(t, other.in, "the config")
		other.end(t)
		queued, queuedDone := background(l, r.linked, RemoteRefs) // gives way itself
		next(t, waiting, "a wait")
		if !going(done) {
			t.Fatal("it gave way to what does not need its part, or to other background work")
		}

		user := start(t.Context(), l, r.linked, RemoteRef("origin", "main"))
		next(t, waiting, "a wait")
		for _, d := range []<-chan error{done, queuedDone} {
			if err := next(t, d, "the background's end"); err != ErrGaveWay {
				t.Errorf("err = %v, want ErrGaveWay", err)
			}
		}
		next(t, user.in, "the user's turn")
		user.end(t)
		if len(l.claims) != 0 {
			t.Errorf("claims left: %v", l.claims)
		}
		select {
		case <-queued:
			t.Error("the one that waited ran")
		default:
		}
	})
	t.Run("its own end", func(t *testing.T) {
		l := New()
		boom := errors.New("exit 128")
		if err := l.DoBackground(t.Context(), r.main, RemoteRefs, func(context.Context) error { return boom }); err != boom {
			t.Errorf("err = %v, want its own", err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if err := l.DoBackground(ctx, r.main, RemoteRefs, func(ctx context.Context) error { return ctx.Err() }); err != context.Canceled {
			t.Errorf("err = %v, want Canceled", err)
		}
	})
}

// A command that fails, or a panic, leaves nothing held.
func TestReleased(t *testing.T) {
	l := New()
	boom := errors.New("signal: killed")
	if err := l.Do(t.Context(), r.main, Config, func(context.Context) error { return boom }); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	func() {
		defer func() { _ = recover() }()
		_ = l.Do(t.Context(), r.main, Config, func(context.Context) error { panic("boom") })
	}()
	if len(l.claims) != 0 {
		t.Fatalf("claims left: %v", l.claims)
	}
}

// A job that holds a repository cannot wait for another, or for its own: it is told at once.
func TestNested(t *testing.T) {
	l := New()
	if Held(t.Context()) {
		t.Fatal("held before any Do")
	}
	for _, dir := range []string{r.linked, r.clone} {
		err := l.Do(t.Context(), r.main, RemoteRefs, func(ctx context.Context) error {
			if !Held(context.WithoutCancel(ctx)) {
				t.Error("the context does not say a repository is held")
			}
			return l.Do(ctx, dir, Config, func(context.Context) error { t.Error("ran"); return nil })
		})
		if !errors.Is(err, ErrNested) {
			t.Errorf("%s: err = %v", dir, err)
		}
	}
}

// A job that waits for a repository gives its worker to another repository's, and one that
// waits for a worker does not keep the repository.
func TestWaitingKeepsNoWorker(t *testing.T) {
	l := New()
	waiting := waits(l)
	pool := make(chan struct{}, 1)
	busy := start(t.Context(), l, r.main, RemoteRefs) // somebody without a worker, as a project's fetch of one branch
	next(t, busy.in, "the first's turn")

	slot, err := TakeSlot(t.Context(), pool)
	if err != nil {
		t.Fatal(err)
	}
	waiter := start(WithSlot(t.Context(), slot), l, r.linked, RemoteRefs)
	next(t, waiting, "a wait")
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	other, err := TakeSlot(ctx, pool) // the only worker: the waiter gave it back
	if err != nil {
		t.Fatalf("the waiter kept the worker: %v", err)
	}
	busy.end(t)

	// The worker is busy in another repository. This one can still be used meanwhile.
	third := start(t.Context(), l, r.main, RemoteRefs)
	next(t, third.in, "the third's turn")
	third.end(t)
	if waiter.running() {
		t.Fatal("it runs without a worker")
	}
	other.Release()
	next(t, waiter.in, "the waiter's turn")
	if len(pool) != 1 {
		t.Fatalf("%d workers busy while it runs, want 1", len(pool))
	}
	waiter.end(t)
	slot.Release()
	if len(pool) != 0 {
		t.Fatalf("%d workers busy, want 0", len(pool))
	}
}

// Nothing is lost when many jobs want repositories, parts and too few workers at once.
func TestManyJobs(t *testing.T) {
	l := New()
	pool := make(chan struct{}, 2)
	var inside [2]atomic.Int32 // per repository: jobs that clash
	dirs := [][]string{{r.main, r.linked}, {r.clone}}
	var jobs sync.WaitGroup
	for i := range 60 {
		repo := i % 3 / 2
		dir := dirs[repo][i%len(dirs[repo])]
		jobs.Go(func() {
			slot, err := TakeSlot(t.Context(), pool)
			if err != nil {
				t.Error(err)
				return
			}
			defer slot.Release()
			if err := l.Do(WithSlot(t.Context(), slot), dir, RemoteRefs, func(context.Context) error {
				if n := inside[repo].Add(1); n != 1 {
					t.Errorf("%d jobs at once in one repository", n)
				}
				if len(pool) > cap(pool) || len(pool) == 0 {
					t.Errorf("%d workers busy", len(pool))
				}
				inside[repo].Add(-1)
				return nil
			}); err != nil {
				t.Error(err)
			}
		})
	}
	finished := make(chan struct{})
	go func() { jobs.Wait(); close(finished) }()
	next(t, finished, "the last job's end")
	if len(pool) != 0 || len(l.claims) != 0 {
		t.Fatalf("%d workers busy, claims %v", len(pool), l.claims)
	}
}

func TestClashes(t *testing.T) {
	all := []Part{Config, RemoteRefs, RemoteRef("origin", "main"), RemoteRef("origin", "mai"), RemoteRef("fork", "main")}
	for i, p := range all {
		for j, q := range all {
			want := i == j || i == 1 && j > 1 || j == 1 && i > 1
			if p.clashes(q) != want {
				t.Errorf("%s and %s: clash = %v", p, q, !want)
			}
		}
	}
	if slices.Contains(all[1:], Config) {
		t.Error("the config is a ref")
	}
}

// BenchmarkDo is what a command pays when nobody is in its way.
func BenchmarkDo(b *testing.B) {
	l := New()
	for b.Loop() {
		_ = l.Do(b.Context(), r.linked, RemoteRefs, func(context.Context) error { return nil })
	}
}
