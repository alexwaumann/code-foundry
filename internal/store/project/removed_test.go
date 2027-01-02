package project

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// removedProject is f's project registered, named "Shop", with an include pattern and a worktree
// the app made, as a removal records it, then unregistered.
func removedProject(t *testing.T, h *harness, f fixture) (Project, Registration, Worktree) {
	t.Helper()
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Rename(ctx, r.ID, "Shop"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.SetIncludeIgnored(ctx, r.ID, []string{".env"}); err != nil {
		t.Fatal(err)
	}
	w, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "cf/a"})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := h.store.Snapshot().Project(r.ID)
	reg := recorded(t, h, p)
	if err := h.store.Unregister(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	return p, reg, w
}

// recorded is p as a removal records it, with its Repository as the store has it now.
func recorded(t *testing.T, h *harness, p Project) Registration {
	t.Helper()
	repo, ok := h.store.RepositoryOf(p.ID)
	if !ok {
		t.Fatalf("no repository of project %s", p.ID)
	}
	return RegistrationOf(p, repo)
}

// A removed project comes back as the project it was: its id, name, the time it was added and
// its include patterns, with its worktrees read again. The id is the recorded one, whatever an
// add of the folder would give it.
func TestRestoreRemovedProject(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	was, reg, w := removedProject(t, h, f)
	if !slices.Equal(reg.Worktrees, []string{w.Path}) {
		t.Fatalf("recorded worktrees %v, want %s", reg.Worktrees, w.Path)
	}
	if got, why := h.store.RegistrationStands(reg); got != undo.AsLeft {
		t.Fatalf("a removed project stands %v (%s)", got, why)
	}
	p, err := h.store.Restore(ctx, reg)
	if err != nil {
		t.Fatal(err)
	}
	if p.ID != was.ID || p.Path != was.Path || p.Name != "Shop" || !p.RegisteredAt.Equal(was.RegisteredAt) || !slices.Equal(p.IncludeIgnored, []string{".env"}) {
		t.Errorf("restored %+v, was %+v", p, was)
	}
	if !slices.ContainsFunc(p.Worktrees, func(x Worktree) bool { return x.Path == w.Path }) {
		t.Errorf("the restored project's worktrees %v lack %s", p.Worktrees, w.Path)
	}
	if got, _ := h.store.RegistrationStands(reg); got != undo.AsBefore {
		t.Errorf("a restored project stands %v", got)
	}
	if _, err := h.store.Restore(ctx, reg); err != nil {
		t.Errorf("restored twice: %v", err)
	}

	// Under an id that is not its folder's.
	if err := h.store.Unregister(ctx, p.ID); err != nil {
		t.Fatal(err)
	}
	other := reg
	other.ID = "0123456789ab"
	q, err := h.store.Restore(ctx, other)
	if err != nil || q.ID != other.ID || q.Path != f.project {
		t.Errorf("restored under its own id: %+v, %v", q, err)
	}
}

// What was made since in its place keeps it: an add of its folder takes the project back (only
// the include patterns the add left empty are put back), a name another project took stays that
// one's, and a folder gone or registered as another project refuses.
func TestRestoreRemovedProjectWhereItsPlaceWasTaken(t *testing.T) {
	ctx := context.Background()
	t.Run("added again", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		was, reg, _ := removedProject(t, h, f)
		if _, err := h.store.Register(ctx, f.project); err != nil {
			t.Fatal(err)
		}
		if got, _ := h.store.RegistrationStands(reg); got != undo.AsBefore {
			t.Fatalf("a project added again stands %v", got)
		}
		p, err := h.store.Restore(ctx, reg)
		if err != nil || p.ID != was.ID || !slices.Equal(p.IncludeIgnored, []string{".env"}) {
			t.Errorf("restored over an add: %+v, %v", p, err)
		}
	})
	t.Run("its name taken", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		_, reg, _ := removedProject(t, h, f)
		o, err := h.store.Register(ctx, f.other)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := h.store.Rename(ctx, o.ID, "shop"); err != nil {
			t.Fatal(err)
		}
		p, err := h.store.Restore(ctx, reg)
		if err != nil || p.Name != "proj" {
			t.Errorf("restored with its name taken: %+v, %v", p, err)
		}
	})
	t.Run("its folder as another project", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		_, reg, _ := removedProject(t, h, f)
		other := reg
		other.ID = "0123456789ab"
		if _, err := h.store.Restore(ctx, other); err != nil {
			t.Fatal(err)
		}
		got, why := h.store.RegistrationStands(reg)
		if _, err := h.store.Restore(ctx, reg); got != undo.Moved || !strings.Contains(why, "added again") || !errorsIsMoved(err) {
			t.Errorf("stands %v (%s); restore: %v", got, why, err)
		}
	})
	t.Run("its id at another folder", func(t *testing.T) {
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		_, reg, _ := removedProject(t, h, f)
		elsewhere := reg
		elsewhere.Path = f.other
		if _, err := h.store.Restore(ctx, elsewhere); err != nil {
			t.Fatal(err)
		}
		got, why := h.store.RegistrationStands(reg)
		if _, err := h.store.Restore(ctx, reg); got != undo.Moved || !strings.Contains(why, f.other) || !errorsIsMoved(err) {
			t.Errorf("stands %v (%s); restore: %v", got, why, err)
		}
	})
	t.Run("its folder not there now", func(t *testing.T) {
		// It may come back, as a folder moved aside for a moment or a disk not mounted: the
		// undo refuses as something that may pass, and works once the folder is back.
		f := newFixture(t)
		h := startHarness(t, "", Options{})
		was, reg, _ := removedProject(t, h, f)
		if err := os.Rename(f.project, f.project+"-aside"); err != nil {
			t.Fatal(err)
		}
		got, _ := h.store.RegistrationStands(reg)
		_, err := h.store.Restore(ctx, reg)
		if got != undo.AsLeft || !errors.Is(err, refuse.ErrPassing) || !strings.Contains(err.Error(), "its folder is not at "+f.project+" now") {
			t.Fatalf("stands %v; restore: %v", got, err)
		}
		if _, ok := h.store.Snapshot().Project(was.ID); ok {
			t.Fatal("registered at a folder that is not there")
		}
		if err := os.Rename(f.project+"-aside", f.project); err != nil {
			t.Fatal(err)
		}
		if p, err := h.store.Restore(ctx, reg); err != nil || p.ID != was.ID {
			t.Errorf("restored once its folder is back: %+v, %v", p, err)
		}
	})
	t.Run("its folder now in another repository", func(t *testing.T) {
		isolateGit(t)
		h := startHarness(t, "", Options{})
		base, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		plain := filepath.Join(base, "outer", "plain")
		if err := os.MkdirAll(plain, 0o755); err != nil {
			t.Fatal(err)
		}
		r, err := h.store.Register(ctx, plain)
		if err != nil {
			t.Fatal(err)
		}
		p, _ := h.store.Snapshot().Project(r.ID)
		reg := recorded(t, h, p)
		if err := h.store.Unregister(ctx, r.ID); err != nil {
			t.Fatal(err)
		}
		git(t, base, "init", "-q", filepath.Join(base, "outer"))
		if _, err := h.store.Restore(ctx, reg); !errorsIsMoved(err) || !strings.Contains(err.Error(), "is inside the repository at") {
			t.Errorf("restore into another repository: %v", err)
		}
		if _, ok := h.store.Snapshot().Project(r.ID); ok {
			t.Error("registered all the same")
		}
	})
}

func errorsIsMoved(err error) bool {
	return err != nil && strings.Contains(err.Error(), undo.ErrMoved.Error())
}

// The end of a removal's undo removes each worktree it held back that is clean and that nothing
// keeps, never its branch, and leaves the rest with why: work of its own, something that holds
// it, a detached HEAD, one gone already, and all of them once the project is back. Twice is once.
func TestFinishRemoved(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	made := map[string]string{}
	for _, b := range []string{"clean", "dirty", "held", "detached", "gone"} {
		w, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "cf/" + b})
		if err != nil {
			t.Fatal(err)
		}
		made[b] = w.Path
	}
	writeFile(t, filepath.Join(made["dirty"], "new.txt"), "n\n")
	git(t, made["detached"], "checkout", "-q", "--detach")
	p, _ := h.store.Snapshot().Project(r.ID)
	reg := recorded(t, h, p)
	if err := h.store.Unregister(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(made["gone"]); err != nil {
		t.Fatal(err)
	}
	hold := func(path string) string {
		if path == made["held"] {
			return "a terminal is open in it"
		}
		return ""
	}
	var heard []string
	removing := func(_ context.Context, w Worktree) { heard = append(heard, w.ProjectID+" "+w.Branch) }

	reasons := func(out []RemovedWorktree) map[string]string {
		got := map[string]string{}
		for _, w := range out {
			for b, path := range made {
				if path == w.Path {
					got[b] = w.Reason
					if w.Removed {
						got[b] = "removed"
					}
				}
			}
		}
		return got
	}
	got := reasons(h.store.FinishRemoved(ctx, reg, hold, removing))
	want := map[string]string{"clean": "removed", "dirty": UncommittedReason, "held": "a terminal is open in it", "detached": "detached HEAD", "gone": "already gone"}
	for b, w := range want {
		if got[b] != w {
			t.Errorf("%s: %q, want %q", b, got[b], w)
		}
	}
	if _, err := os.Stat(made["clean"]); !os.IsNotExist(err) {
		t.Errorf("the clean worktree is still there: %v", err)
	}
	git(t, f.project, "rev-parse", "--verify", "-q", "cf/clean") // its branch stays
	if !slices.Equal(heard, []string{r.ID + " cf/clean"}) {
		t.Errorf("heard of %v before removal", heard)
	}

	// Twice: the removed one is gone already, the rest as they were.
	if got := reasons(h.store.FinishRemoved(ctx, reg, hold, removing))["clean"]; got != "already gone" {
		t.Errorf("twice: %q", got)
	}

	// Back: nothing goes.
	if _, err := h.store.Restore(ctx, reg); err != nil {
		t.Fatal(err)
	}
	for b, why := range reasons(h.store.FinishRemoved(ctx, reg, nil, nil)) {
		if why != "its project was added again" {
			t.Errorf("%s with the project back: %q", b, why)
		}
	}
}

// A worktree that a cleanup held past its project's removal, such as an archive's undo, is
// finished by its path once the project is gone: by FinishRemoved's rules, only where the app made
// it for that project.
func TestFinishUnregistered(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	made := map[string]string{}
	for _, b := range []string{"clean", "dirty", "held"} {
		w, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "cf/" + b})
		if err != nil {
			t.Fatal(err)
		}
		made[b] = w.Path
	}
	writeFile(t, filepath.Join(made["dirty"], "new.txt"), "n\n")
	ours := filepath.Join(filepath.Dir(made["clean"]), "agents-own")
	git(t, f.project, "worktree", "add", "-q", "-b", "agents-own", ours)
	p, _ := h.store.Snapshot().Project(r.ID)
	reg := recorded(t, h, p)
	if err := h.store.Unregister(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	hold := func(path string) string {
		if path == made["held"] {
			return "kept until 3:27 PM, so the archive can be undone"
		}
		return ""
	}
	var heard []string
	removing := func(_ context.Context, w Worktree) { heard = append(heard, w.ProjectID+" "+w.Branch) }

	for _, tt := range []struct {
		name, id, path, why string
	}{
		{"another project's id", "0123456789ab", made["clean"], "not made by Code Foundry for this project"},
		{"one the app did not make", r.ID, ours, "not made by Code Foundry for this project"},
		{"dirty", r.ID, made["dirty"], UncommittedReason},
		{"held", r.ID, made["held"], "kept until 3:27 PM, so the archive can be undone"},
		{"clean", r.ID, made["clean"], ""},
		{"twice", r.ID, made["clean"], "not made by Code Foundry for this project"},
	} {
		got := h.store.FinishUnregistered(ctx, tt.id, tt.path, hold, removing)
		if got.Reason != tt.why || got.Removed != (tt.why == "") {
			t.Errorf("%s: %+v, want the reason %q", tt.name, got, tt.why)
		}
	}
	if _, err := os.Stat(made["clean"]); !os.IsNotExist(err) {
		t.Errorf("the clean worktree is still there: %v", err)
	}
	if _, err := os.Stat(ours); err != nil {
		t.Errorf("the worktree the app did not make went: %v", err)
	}
	git(t, f.project, "rev-parse", "--verify", "-q", "cf/clean") // its branch stays
	if !slices.Equal(heard, []string{r.ID + " cf/clean"}) {
		t.Errorf("heard of %v before removal", heard)
	}

	// The project added again: its own cleanup decides.
	if _, err := h.store.Restore(ctx, reg); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(made["dirty"], "new.txt")); err != nil {
		t.Fatal(err)
	}
	if got := h.store.FinishUnregistered(ctx, r.ID, made["dirty"], nil, nil); got.Removed || got.Reason != "its project was added again" {
		t.Errorf("with the project back: %+v", got)
	}
}

func TestParseRegistrationQuotesNothing(t *testing.T) {
	_, err := ParseRegistration(undo.Part{ID: "project:x", Data: []byte(`{"id":"x","name":"secret-token-123"`)})
	if err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("error %v", err)
	}
}

// While a project is removed, nothing reaches the worktrees its removal holds back: every cleanup
// and delete goes through its registered project, also after a restart. So the undo finds them
// as it left them, and only its end (FinishRemoved) removes them.
func TestRemovedProjectWorktreesOutOfReach(t *testing.T) {
	f := newFixture(t)
	dbPath, wtRoot := filepath.Join(t.TempDir(), "db.sqlite"), filepath.Join(f.base, "wt")
	h := startHarness(t, dbPath, Options{WorktreeRoot: wtRoot})
	ctx := context.Background()
	_, reg, w := removedProject(t, h, f)
	reach := func(h *harness) {
		t.Helper()
		if _, err := Cleanup(ctx, h.store, CleanupOptions{ProjectID: reg.ID, Verdict: ArchivedVerdict}); !errors.Is(err, ErrNotFound) {
			t.Errorf("Cleanup of a removed project: %v", err)
		}
		if err := h.store.RemoveWorktree(ctx, RemoveWorktreeOptions{ProjectID: reg.ID, Path: w.Path, Force: true}); !errors.Is(err, ErrNotFound) {
			t.Errorf("RemoveWorktree of a removed project's: %v", err)
		}
		if _, err := os.Stat(w.Path); err != nil {
			t.Errorf("the held worktree went: %v", err)
		}
	}
	reach(h)
	h.close()
	h = startHarness(t, dbPath, Options{WorktreeRoot: wtRoot})
	reach(h)
	if _, err := h.store.Restore(ctx, reg); err != nil {
		t.Fatal(err)
	}
	if p, _ := h.store.Snapshot().Project(reg.ID); !slices.ContainsFunc(p.Worktrees, func(x Worktree) bool { return x.Path == w.Path && x.Managed }) {
		t.Errorf("back without its worktree, or not as the app's: %+v", p.Worktrees)
	}
}
