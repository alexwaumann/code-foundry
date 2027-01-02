package project

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// failingGit is git that, while failing holds an error, fails command (its first argument) in
// dir, as git that timed out or broke would; the rest runs.
type failingGit struct {
	dir, command string
	failing      atomic.Pointer[error]
}

func (r *failingGit) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if e := r.failing.Load(); e != nil && dir == r.dir && args[0] == r.command {
		return nil, *e
	}
	return ExecRunner{}.Run(ctx, dir, args...)
}

// Another repository at a removed project's folder takes its place: the undo refuses it as
// changed, and its end removes none of the worktrees. Where git cannot tell which repository is
// there, the undo refuses as something that may pass and says so, its end removes nothing, and
// it works once git can tell.
func TestRemovedProjectsFolderIsChecked(t *testing.T) {
	ctx := context.Background()
	t.Run("another repository at its folder", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		was, reg, w := removedProject(t, h, f)
		if err := os.Rename(f.project, f.project+"-gone"); err != nil {
			t.Fatal(err)
		}
		git(t, f.base, "init", "-q", "-b", "main", f.project)
		git(t, f.project, "commit", "-q", "--allow-empty", "-m", "one")
		git(t, f.project, "remote", "add", "origin", "https://example.com/acme/else.git")

		if got, _ := h.store.RegistrationStands(reg); got != undo.AsLeft {
			t.Errorf("RegistrationStands = %v; it runs no git, so it cannot see another repository", got)
		}
		got, why := h.store.RegistrationChecked(ctx, reg)
		if got != undo.Moved || why != "another repository is at "+f.project+" now, not the project's" {
			t.Errorf("RegistrationChecked = %v (%s); want its place taken", got, why)
		}
		_, err := h.store.Restore(ctx, reg)
		if !errorsIsMoved(err) || errors.Is(err, refuse.ErrPassing) || !strings.Contains(err.Error(), "another repository is at") {
			t.Errorf("Restore = %v; want refused as changed", err)
		}
		if _, ok := h.store.Snapshot().Project(was.ID); ok {
			t.Error("registered at another repository")
		}
		for _, out := range h.store.FinishRemoved(ctx, reg, nil, nil) {
			if out.Removed || !strings.Contains(out.Reason, "another repository is at") {
				t.Errorf("the end of the undo: %+v; want it kept", out)
			}
		}
		if _, err := os.Stat(w.Path); err != nil {
			t.Errorf("the worktree went: %v", err)
		}
	})
	for _, command := range []string{"rev-parse", "remote"} {
		t.Run("git cannot tell: "+command+" failed", func(t *testing.T) {
			f := newFixture(t)
			runner := &failingGit{dir: f.project, command: command}
			h := startHarness(t, "", Options{Runner: runner})
			was, reg, w := removedProject(t, h, f)
			var timedOut error = &GitError{Dir: f.project, ExitCode: -1, Err: context.DeadlineExceeded}
			runner.failing.Store(&timedOut)

			if got, why := h.store.RegistrationChecked(ctx, reg); got != undo.AsLeft {
				t.Errorf("RegistrationChecked = %v (%s); want as the removal left it", got, why)
			}
			_, err := h.store.Restore(ctx, reg)
			if !errors.Is(err, refuse.ErrPassing) || errorsIsMoved(err) ||
				!strings.Contains(err.Error(), "could not check the folder at "+f.project+": context deadline exceeded; try again") {
				t.Errorf("Restore = %v; want a refusal that may pass", err)
			}
			if _, ok := h.store.Snapshot().Project(was.ID); ok {
				t.Error("registered all the same")
			}
			for _, out := range h.store.FinishRemoved(ctx, reg, nil, nil) {
				if out.Removed || !strings.Contains(out.Reason, "could not check the folder") {
					t.Errorf("the end of the undo: %+v; want it kept", out)
				}
			}
			if _, err := os.Stat(w.Path); err != nil {
				t.Errorf("the worktree went: %v", err)
			}

			runner.failing.Store(nil)
			if p, err := h.store.Restore(ctx, reg); err != nil || p.ID != was.ID {
				t.Errorf("restored once git can tell: %+v, %v", p, err)
			}
		})
	}
}

// A project removed after a move comes back at the folder it moved to, under its id: also where
// another project was added at the folder it left, which keeps its own id. Where the folder it
// moved to was added again, the add has its id, and the undo only fills in what the add left out.
func TestRemovalOfAMovedProject(t *testing.T) {
	ctx := context.Background()
	moveAndRemove := func(t *testing.T, h *harness, f fixture) (Registration, Worktree, string) {
		t.Helper()
		r, err := h.store.Register(ctx, f.project)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := h.store.SetIncludeIgnored(ctx, r.ID, []string{".env"}); err != nil {
			t.Fatal(err)
		}
		w, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "cf/a"})
		if err != nil {
			t.Fatal(err)
		}
		b := f.project + "-b"
		if err := os.Rename(f.project, b); err != nil {
			t.Fatal(err)
		}
		if _, err := h.store.Locate(ctx, r.ID, b); err != nil {
			t.Fatal(err)
		}
		p, _ := h.store.Snapshot().Project(r.ID)
		reg := recorded(t, h, p)
		if reg.Path != b {
			t.Fatalf("recorded at %s, want the folder it moved to, %s", reg.Path, b)
		}
		if err := h.store.Unregister(ctx, r.ID); err != nil {
			t.Fatal(err)
		}
		return reg, w, b
	}

	t.Run("another project at the folder it left", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		reg, w, b := moveAndRemove(t, h, f)
		git(t, f.base, "init", "-q", "-b", "main", f.project)
		o, err := h.store.Register(ctx, f.project)
		if err != nil {
			t.Fatal(err)
		}
		if o.ID == reg.ID {
			t.Fatalf("the project at the folder it left has its id %s", o.ID)
		}
		if got, why := h.store.RegistrationChecked(ctx, reg); got != undo.AsLeft {
			t.Fatalf("RegistrationChecked = %v (%s); want as the removal left it", got, why)
		}
		p, err := h.store.Restore(ctx, reg)
		if err != nil || p.ID != reg.ID || p.Path != b || !slices.Equal(p.IncludeIgnored, []string{".env"}) {
			t.Fatalf("restored %+v, %v; want %s at %s", p, err, reg.ID, b)
		}
		if !slices.ContainsFunc(p.Worktrees, func(x Worktree) bool { return x.Path == w.Path }) {
			t.Errorf("the restored project's worktrees %v lack %s", p.Worktrees, w.Path)
		}
		if q, ok := h.store.Snapshot().Project(o.ID); !ok || q.Path != f.project {
			t.Errorf("the other project: %+v, %v; want it at %s still", q, ok, f.project)
		}
	})
	t.Run("the folder it moved to added again", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		reg, _, b := moveAndRemove(t, h, f)
		added, err := h.store.Register(ctx, b)
		if err != nil {
			t.Fatal(err)
		}
		if added.ID != reg.ID || len(added.IncludeIgnored) != 0 {
			t.Fatalf("added again as %+v; want its id %s back, without include patterns", added, reg.ID)
		}
		if got, _ := h.store.RegistrationChecked(ctx, reg); got != undo.AsBefore {
			t.Errorf("RegistrationChecked = %v; want back", got)
		}
		p, err := h.store.Restore(ctx, reg)
		if err != nil || p.ID != reg.ID || p.Path != b || !slices.Equal(p.IncludeIgnored, []string{".env"}) {
			t.Errorf("restored %+v, %v; want the add with its include patterns filled in", p, err)
		}
	})
}

// A token in a project's origin never reaches its removal's record: the origin is recorded
// without its login, also where the one who hands it over did not take it out.
func TestRemovalRecordsNoLogin(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	git(t, f.project, "remote", "set-url", "origin", "https://ann:tok-secret@example.com/acme/proj.git")
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	p, _ := h.store.Snapshot().Project(r.ID)
	part := recorded(t, h, p).Part()
	if bytes.Contains(part.Data, []byte("tok-secret")) || bytes.Contains(part.Data, []byte("ann")) {
		t.Errorf("the record holds the login: %s", part.Data)
	}
	if reg, err := ParseRegistration(part); err != nil || reg.OriginURL != "https://example.com/acme/proj.git" {
		t.Errorf("recorded origin %q (%v); want it without its login", reg.OriginURL, err)
	}
	if got := RegistrationOf(p, Repository{Git: true, OriginURL: "https://ann:tok-secret@example.com/acme/proj.git"}).OriginURL; got != "https://example.com/acme/proj.git" {
		t.Errorf("RegistrationOf kept the login it was handed: %s", got)
	}
}

// A move whose followers did not run yet (the daemon stopped in between) stays to follow through
// a removal and its undo: they match by path, so the threads and tabs at the folder it left
// follow it to where the undo brings the project back.
func TestRemovalLeavesAMoveToFollow(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{}) // no follower yet: a move stays to follow
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	b := filepath.Join(f.base, "moved")
	if err := os.Rename(f.project, b); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Locate(ctx, r.ID, b); err != nil {
		t.Fatal(err)
	}
	toFollow := func() int {
		t.Helper()
		var n int
		if err := h.store.db.QueryRowContext(ctx, `SELECT count(*) FROM project_moves_following WHERE project_id = ?`, r.ID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	p, _ := h.store.Snapshot().Project(r.ID)
	reg := recorded(t, h, p)
	if err := h.store.Unregister(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if toFollow() != 1 {
		t.Fatal("the removal dropped the move to follow")
	}
	if _, err := h.store.Restore(ctx, reg); err != nil {
		t.Fatal(err)
	}
	if toFollow() != 1 {
		t.Fatal("the undo dropped the move to follow")
	}
	var followed []string
	if err := h.store.FollowMoves(ctx, func(_ context.Context, id, from, to string) {
		followed = append(followed, id+" "+from+" "+to)
	}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(followed, []string{r.ID + " " + f.project + " " + b}) || toFollow() != 0 {
		t.Errorf("followed %v (%d left); want the move to %s once", followed, toFollow(), b)
	}
}
