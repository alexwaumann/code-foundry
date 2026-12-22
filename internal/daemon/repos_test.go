package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/repolock/repolocktest"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/newproject"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// logged is a log that delivers the lines that are one of want. A line is its message, and
// its part where it has one.
type logged struct {
	want  []string
	lines chan string
}

func (l logged) Enabled(context.Context, slog.Level) bool { return true }
func (l logged) WithAttrs([]slog.Attr) slog.Handler       { return l }
func (l logged) WithGroup(string) slog.Handler            { return l }
func (l logged) Handle(_ context.Context, r slog.Record) error {
	line := r.Message
	r.Attrs(func(a slog.Attr) bool {
		if a.Key == "part" {
			line += " " + a.Value.String()
		}
		return true
	})
	if slices.Contains(l.want, line) {
		l.lines <- line
	}
	return nil
}

func waitsFor(p repolock.Part) string {
	return "waiting for another git command in the repository " + string(p)
}

// openedStores opens a daemon's stores on a scratch home with a repository in it, and
// delivers the lines of its log that are one of want.
func openedStores(t *testing.T, want ...string) (s *stores, home, dir string, lines <-chan string) {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(home, ".gitconfig"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	gitIn(t, home, "config", "--global", "user.name", "T")
	gitIn(t, home, "config", "--global", "user.email", "t@example.com")
	cf, bin := filepath.Join(home, "cf"), filepath.Join(home, "bin")
	for _, d := range []string{cf, bin} {
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, tool := range []string{"claude", "gh"} { // never the user's
		if err := os.WriteFile(filepath.Join(bin, tool), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	dir = filepath.Join(home, "repo")
	gitIn(t, home, "init", "-q", "-b", "main", dir)
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "one")

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	log := logged{want: want, lines: make(chan string, 64)}
	s, err = openStores(ctx, slog.New(log), paths.New(cf), nil, nil, "", capability.NewRegistry(nil), presence.New(), nil)
	if err != nil {
		t.Fatal(err)
	}
	return s, home, dir, log.lines
}

// The stores that run git take turns with each other, not each with itself.
func TestStoresShareRepositories(t *testing.T) {
	s, home, dir, waits := openedStores(t, waitsFor(repolock.Config), waitsFor(repolock.RemoteRefs), waitsFor(repolock.RemoteRef("origin", "main")))
	t.Cleanup(func() { _ = s.close() })
	p, err := s.project.Register(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	waiting := func(name string, part repolock.Part, job func(ctx context.Context)) {
		ctx, cancel := context.WithCancel(t.Context())
		ended := make(chan struct{})
		if err := s.repos.Do(t.Context(), dir, part, func(context.Context) error {
			go func() { job(ctx); close(ended) }()
			repolocktest.Next(t, waits, "wait of "+name)
			cancel()
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		repolocktest.Next(t, ended, "end of "+name)
	}
	waiting("publish", repolock.Config, func(ctx context.Context) {
		_, _ = s.newProjects.Publish(ctx, newproject.PublishOptions{ProjectID: p.ID, Owner: "me", Visibility: newproject.Private})
	})
	gitIn(t, dir, "remote", "add", "origin", filepath.Join(home, "nowhere"))
	gitIn(t, dir, "update-ref", "refs/remotes/origin/main", "main")
	if err := s.project.Refresh(t.Context(), p.ID); err != nil {
		t.Fatal(err)
	}
	waiting("the project store", repolock.RemoteRefs, func(ctx context.Context) { _ = s.project.FetchBranch(ctx, dir, "origin", "main") })
	waiting("gitops", repolock.RemoteRefs, func(ctx context.Context) {
		_, _ = s.gitops.Fetch(ctx, gitops.FetchOptions{WorktreePath: dir})
	})
}

// Shutting down ends the waits, and whoever was waiting leaves off there. A thread that was
// to get origin's branch does not get a new one of that name instead.
func TestCloseWhileAThreadWaits(t *testing.T) {
	const branch = "fix/theirs"
	s, home, dir, asked := openedStores(t, "branch found on origin", waitsFor(repolock.RemoteRef("origin", branch)))
	origin, other := filepath.Join(home, "origin.git"), filepath.Join(home, "other")
	gitIn(t, home, "clone", "-q", "--bare", dir, origin)
	gitIn(t, dir, "remote", "add", "origin", origin)
	gitIn(t, dir, "fetch", "-q")
	gitIn(t, home, "clone", "-q", origin, other)
	gitIn(t, other, "switch", "-q", "-c", branch)
	gitIn(t, other, "commit", "-q", "--allow-empty", "-m", "theirs")
	gitIn(t, other, "push", "-q", "origin", branch)
	p, err := s.project.Register(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Do(t.Context(), dir, repolock.RemoteRefs, func(context.Context) error {
		if _, err := s.thread.Create(t.Context(), thread.CreateOptions{
			ProjectID: p.ID, Name: "Theirs", InitialPrompt: "x", NewWorktree: &thread.NewWorktree{Branch: branch}, BackgroundSetup: true,
		}); err != nil {
			return err
		}
		repolocktest.Next(t, asked, "look at origin")
		closed := make(chan error, 1)
		go func() { closed <- s.close() }()
		return repolocktest.Next(t, closed, "end of the shutdown while the repository is held")
	}); err != nil {
		t.Fatal(err)
	}
	for _, th := range s.thread.Snapshot().Threads {
		for _, st := range th.Setup.Steps {
			if st.Kind == thread.SetupStepName && st.Branch == branch && !st.Existing {
				t.Errorf("the thread was told that %s is a new branch", branch)
			}
		}
	}
	if got, want := gitIn(t, dir, "for-each-ref", "--format=%(objectname)", "refs/heads/"+branch), gitIn(t, other, "rev-parse", branch); got != "" && got != want {
		t.Errorf("%s is at %s, want origin's %s or no branch", branch, got, want)
	}
}
