package gitops

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// checkouts is every kind of directory an operation is started from, around the
// registered checkout world.a.
type checkouts struct {
	*world
	src             string // a/src
	link, linkSrc   string // symlinks to a and to a/src
	nested          string // a repository in a/vendor, not registered
	submodule       string // a/mod
	linked, inner   string // linked worktrees of a: beside it, and under a/.worktrees
	plain, plainSub string // not a repository
}

func mkdir(t *testing.T, elem ...string) string {
	t.Helper()
	p := filepath.Join(elem...)
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func symlink(t *testing.T, to, at string) string {
	t.Helper()
	if err := os.Symlink(to, at); err != nil {
		t.Fatal(err)
	}
	return at
}

func newCheckouts(t *testing.T) *checkouts {
	t.Helper()
	w := newWorld(t, Options{})
	root, links := filepath.Dir(w.a), t.TempDir()
	c := &checkouts{world: w, src: mkdir(t, w.a, "src"), submodule: filepath.Join(w.a, "mod"),
		linked: filepath.Join(root, "linked"), inner: filepath.Join(w.a, ".worktrees", "inner")}
	mkdir(t, w.b, "src")
	c.link, c.linkSrc = symlink(t, w.a, filepath.Join(links, "a")), symlink(t, c.src, filepath.Join(links, "src"))
	c.nested = mkdir(t, w.a, "vendor", "nested")
	git(t, c.nested, "init", "-q")
	mkdir(t, c.nested, "pkg")
	git(t, w.a, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", w.origin, "mod")
	mkdir(t, c.submodule, "pkg")
	git(t, w.a, "worktree", "add", "-q", "-b", "linked", c.linked)
	mkdir(t, c.linked, "src")
	git(t, w.a, "worktree", "add", "-q", "-b", "inner", c.inner)
	c.plain = mkdir(t, root, "plain")
	c.plainSub = mkdir(t, c.plain, "notes")
	return c
}

// manager is a manager of its own, with a new c.journal, whose operations block while
// they run key until release.
func (c *checkouts) manager(t *testing.T, key string) (m *Manager, fr *fakeRunner, sub *bus.Subscription[operation.Event], release func()) {
	t.Helper()
	gate := make(chan struct{})
	release = sync.OnceFunc(func() { close(gate) })
	fr = &fakeRunner{block: map[string]chan struct{}{key: gate}, reply: map[string]operation.Result{"fetch": {}, "pull": {}, "push": {}}}
	b := bus.New()
	c.journal = operation.NewJournal(b, nil)
	m = New(Options{Journal: c.journal, Projects: c.projects, Runner: fr})
	sub = bus.Subscribe[operation.Event](b, 64)
	t.Cleanup(func() { release(); _ = m.Close(); sub.Close() })
	return m, fr, sub, release
}

// TestQueueByCheckout runs a fetch that blocks, then starts a second one: it waits when
// both directories are in one checkout, and runs beside the first otherwise. An
// operation's first event says which, so nothing here is timed.
func TestQueueByCheckout(t *testing.T) {
	c := newCheckouts(t)
	tests := []struct {
		name          string
		first, second string
		waits         bool
	}{
		{"the root, then the root", c.a, c.a, true},
		{"the root, then a child", c.a, c.src, true},
		{"a child, then the root", c.src, c.a, true},
		{"the root, then a symlink to it", c.a, c.link, true},
		{"the root, then a child through a symlink", c.a, filepath.Join(c.link, "src"), true},
		{"the root, then a symlink to a child", c.a, c.linkSrc, true},
		{"another checkout", c.a, c.b, false},
		{"a nested repository", c.a, c.nested, false},
		{"a child beside a nested repository's child", c.src, filepath.Join(c.nested, "pkg"), false},
		{"a nested repository, then its child", c.nested, filepath.Join(c.nested, "pkg"), true},
		{"a submodule", c.a, c.submodule, false},
		{"a submodule, then its child", c.submodule, filepath.Join(c.submodule, "pkg"), true},
		{"a linked worktree", c.a, c.linked, false},
		{"a linked worktree, then its child", c.linked, filepath.Join(c.linked, "src"), true},
		{"a linked worktree under the checkout", c.a, c.inner, false},
		{"an unregistered checkout, then its child", c.b, filepath.Join(c.b, "src"), true},
		{"a folder outside every repository", c.a, c.plain, false},
		{"that folder twice", c.plain, c.plain, true},
		{"that folder, then its child", c.plain, c.plainSub, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m, fr, sub, release := c.manager(t, "fetch")
			var wg sync.WaitGroup
			fetch := func(dir string) operation.Event {
				wg.Go(func() { _, _ = m.Fetch(context.Background(), FetchOptions{WorktreePath: dir}) })
				ev := next(t, sub)
				if want := resolved(t, dir); ev.Op.WorktreePath != want {
					t.Fatalf("event for %s, want %s", ev.Op.WorktreePath, want)
				}
				return ev
			}
			if ev := fetch(tt.first); ev.Type != operation.Started || ev.Op.ID != c.journal.ID(1) {
				t.Fatalf("first op = %+v, want the first one started", ev)
			}
			ev := fetch(tt.second)
			if waits := ev.Type == operation.Queued; waits != tt.waits || ev.Op.ID != c.journal.ID(2) {
				t.Errorf("second op waits = %v, want %v (%+v)", waits, tt.waits, ev)
			}
			release()
			wg.Wait()

			// Each command ran in the directory its caller gave.
			var dirs []string
			for _, call := range fr.called("fetch") {
				dirs = append(dirs, call.Dir)
			}
			want := []string{resolved(t, tt.first), resolved(t, tt.second)}
			if slices.Sort(dirs); !slices.Equal(dirs, slices.Sorted(slices.Values(want))) {
				t.Errorf("fetched in %v, want %v", dirs, want)
			}
		})
	}
}

// TestEveryGitOperationQueuesByCheckout: each operation that reads or writes the
// checkout waits for a fetch of its root, and spawns no process to find that out.
func TestEveryGitOperationQueuesByCheckout(t *testing.T) {
	c := newCheckouts(t)
	tests := map[operation.Kind]func(*Manager) (operation.Op, error){
		operation.KindFetch: func(m *Manager) (operation.Op, error) { return m.Fetch(t.Context(), FetchOptions{WorktreePath: c.src}) },
		operation.KindPull:  func(m *Manager) (operation.Op, error) { return m.Pull(t.Context(), PullOptions{WorktreePath: c.src}) },
		operation.KindPush:  func(m *Manager) (operation.Op, error) { return m.Push(t.Context(), PushOptions{WorktreePath: c.src}) },
		operation.KindPRCreate: func(m *Manager) (operation.Op, error) {
			return m.Do(t.Context(), Job{Kind: operation.KindPRCreate, WorktreePath: c.src, Body: func(context.Context, *Run) (string, string, error) { return "", "", nil }})
		},
	}
	for kind, start := range tests {
		t.Run(kind.String(), func(t *testing.T) {
			m, fr, sub, release := c.manager(t, "fetch")
			var wg sync.WaitGroup
			wg.Go(func() { _, _ = m.Fetch(context.Background(), FetchOptions{WorktreePath: c.a}) })
			if ev := next(t, sub); ev.Type != operation.Started {
				t.Fatalf("first event = %+v", ev)
			}
			fr.mu.Lock()
			before := len(fr.calls)
			fr.mu.Unlock()
			wg.Go(func() { _, _ = start(m) })
			ev := next(t, sub)
			if ev.Type != operation.Queued || ev.Op.Kind != kind || ev.Op.WorktreePath != c.src || ev.Op.ProjectID != "ra" {
				t.Errorf("event = %+v, want %s queued in %s", ev, kind, c.src)
			}
			// The first fetch may reach the runner after its Started event.
			fr.mu.Lock()
			for _, call := range fr.calls[before:] {
				if runnerKey(call) != "fetch" {
					t.Errorf("submitting ran %s", call)
				}
			}
			fr.mu.Unlock()
			release()
			wg.Wait()
		})
	}
}

// A caller that leaves while its operation waits gets its context's error at once; the
// operation keeps its place and runs.
func TestCallerLeavesWhileQueued(t *testing.T) {
	c := newCheckouts(t)
	m, fr, sub, release := c.manager(t, "fetch")
	var wg sync.WaitGroup
	wg.Go(func() { _, _ = m.Fetch(context.Background(), FetchOptions{WorktreePath: c.a}) })
	if ev := next(t, sub); ev.Type != operation.Started {
		t.Fatalf("first event = %+v", ev)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	errc := make(chan error, 1)
	go func() {
		_, err := m.Fetch(ctx, FetchOptions{WorktreePath: c.src})
		errc <- err
	}()
	queued := next(t, sub)
	if queued.Type != operation.Queued {
		t.Fatalf("second event = %+v, want queued", queued)
	}
	cancel()
	select {
	case err := <-errc:
		// The fetch keeps its place, and the caller is told that it goes on.
		if left := (*detached.Error)(nil); !errors.Is(err, context.Canceled) || !errors.As(err, &left) || left.What != queued.Op.Title || left.Follow != "worktree.list" {
			t.Fatalf("err = %v, want the caller's cancellation, and that %s goes on", err, queued.Op.Title)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Fetch did not return after the caller cancelled")
	}
	if s := c.journal.Snapshot(); len(s.Ops) != 2 || s.Ops[1].ID != queued.Op.ID || s.Ops[1].State != operation.StateQueued {
		t.Fatalf("after the caller left: %+v, want its op still queued", s.Ops)
	}
	release()
	var got []string
	for range 3 {
		ev := next(t, sub)
		got = append(got, ev.Op.ID+" "+stateName(ev.Op.State))
	}
	if want := []string{c.journal.ID(1) + " succeeded", c.journal.ID(2) + " running", c.journal.ID(2) + " succeeded"}; !slices.Equal(got, want) {
		t.Errorf("events = %s, want %s", strings.Join(got, ", "), strings.Join(want, ", "))
	}
	wg.Wait()
	if calls := fr.called("fetch"); len(calls) != 2 || calls[1].Dir != c.src {
		t.Errorf("fetches = %+v, want the second in %s", calls, c.src)
	}
}

func stateName(s operation.State) string {
	return map[operation.State]string{operation.StateQueued: "queued", operation.StateRunning: "running",
		operation.StateSucceeded: "succeeded", operation.StateFailed: "failed"}[s]
}

// An operation holds its whole checkout, whichever directory it was started from, from
// the moment it is queued until it finishes; a repository inside it is another checkout.
func TestBusy(t *testing.T) {
	c := newCheckouts(t)
	tests := []struct {
		name, at string
		busy     []string
		free     []string
	}{
		{"from a child", c.src, []string{c.a, c.src, c.link}, []string{c.b, c.nested, c.linked, c.inner, c.submodule}},
		{"through a symlink", c.linkSrc, []string{c.a}, []string{c.nested}},
		{"from a nested repository's child", filepath.Join(c.nested, "pkg"), []string{c.nested}, []string{c.a}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m, _, sub, release := c.manager(t, "fetch")
			check := func(when string, busy bool) {
				t.Helper()
				for _, dir := range tt.busy {
					if m.Busy(dir) != busy {
						t.Errorf("%s: Busy(%s) = %v", when, dir, !busy)
					}
				}
				for _, dir := range tt.free {
					if m.Busy(dir) {
						t.Errorf("%s: Busy(%s) = true", when, dir)
					}
				}
			}
			check("before", false)
			var wg sync.WaitGroup
			for _, want := range []operation.EventType{operation.Started, operation.Queued} {
				wg.Go(func() { _, _ = m.Fetch(context.Background(), FetchOptions{WorktreePath: tt.at}) })
				if ev := next(t, sub); ev.Type != want {
					t.Fatalf("event = %+v, want type %d", ev, want)
				}
				check("with a fetch there", true)
			}
			release()
			var last operation.Event
			for range 3 { // finished, started, finished
				last = next(t, sub)
			}
			if last.Type != operation.Finished {
				t.Fatalf("last event = %+v", last)
			}
			check("once the last is finished", false)
			wg.Wait()
		})
	}
}

func TestCheckout(t *testing.T) {
	c := newCheckouts(t)
	bare := mkdir(t, c.origin, "hooks")
	emptyGit := mkdir(t, c.a, "empty")
	mkdir(t, emptyGit, ".git")
	badFile := mkdir(t, c.a, "bad", "sub")
	if err := os.WriteFile(filepath.Join(c.a, "bad", ".git"), []byte("nonsense"), 0o644); err != nil {
		t.Fatal(err)
	}
	tests := []struct{ name, dir, want string }{
		{"the root", c.a, c.a},
		{"a child", c.src, c.a},
		{"a symlink to a child", c.linkSrc, c.a},
		{"a trailing slash", c.src + "/", c.a},
		{"a nested repository", filepath.Join(c.nested, "pkg"), c.nested},
		{"a submodule", filepath.Join(c.submodule, "pkg"), c.submodule},
		{"a linked worktree", filepath.Join(c.linked, "src"), c.linked},
		{"a linked worktree under the checkout", c.inner, c.inner},
		{"not registered", filepath.Join(c.b, "src"), c.b},
		{"inside .git", filepath.Join(c.a, ".git", "refs"), c.a},
		{"a bare repository", bare, c.origin},
		{"a .git git walks past", emptyGit, c.a},
		{"a .git file git stops at", badFile, filepath.Join(c.a, "bad")},
		{"not a repository", c.plainSub, c.plainSub},
		{"gone", filepath.Join(c.plain, "gone"), filepath.Join(c.plain, "gone")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Checkout(tt.dir); got != tt.want {
				t.Errorf("Checkout(%s) = %s, want %s", tt.dir, got, tt.want)
			}
		})
	}
}

func BenchmarkCheckout(b *testing.B) {
	root := b.TempDir()
	dir := filepath.Join(root, "a", "b", "c", "d")
	for _, p := range []string{dir, filepath.Join(root, ".git")} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			b.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "HEAD"), []byte("ref: refs/heads/main\n"), 0o644); err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		Checkout(dir)
	}
}
