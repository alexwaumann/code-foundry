package project

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// branchRules are git.branch.delete's rules for the undo store's start, over g: how a branch
// stands (BranchStands), and nothing held back to finish.
type branchRules struct{ g *Git }

func (r branchRules) Stands(ctx context.Context, _ undo.Undo, p undo.Part) (undo.Where, string) {
	b, err := ParseBranchGone(p)
	if err != nil {
		return undo.Moved, err.Error()
	}
	return r.g.BranchStands(ctx, b)
}

func (branchRules) Finish(context.Context, undo.Undo, undo.Part) {}

// branchUndos is an undo store whose start knows branches, and the recorder of one delete's call.
func branchUndos(t *testing.T, g *Git) (*undo.Manager, context.Context, *undo.Recorder) {
	t.Helper()
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	m.SetRules(branchRules{g})
	rec := m.Recorder(undo.Plan{Command: "git.branch.delete", Principal: undo.User, Class: undo.Compensating, Label: "Deleted branch work"})
	return m, undo.WithRecorder(context.Background(), rec), rec
}

// pushedWork is a branch "work" with a commit of its own, pushed to origin, and its tip.
func pushedWork(t *testing.T, f fixture) string {
	t.Helper()
	git(t, f.project, "checkout", "-q", "-b", "work")
	writeFile(t, filepath.Join(f.project, "w.txt"), "w\n")
	git(t, f.project, "add", ".")
	git(t, f.project, "commit", "-q", "-m", "work")
	git(t, f.project, "push", "-q", "-u", "origin", "work")
	git(t, f.project, "checkout", "-q", "main")
	return git(t, f.project, "rev-parse", "work")
}

// A delete records its undo with a part for each place the branch went from, at the commit it
// was at; each stands as the delete left it until the branch is there again, back at that commit
// or made again at another.
func TestDeleteBranchRecordsItsUndo(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	tip := pushedWork(t, f)
	_, dctx, rec := branchUndos(t, h.store)
	if _, err := h.store.DeleteBranch(dctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "work", Remote: true, Force: true}); err != nil {
		t.Fatal(err)
	}
	u, warning := rec.Made(ctx)
	if u == nil || warning != "" {
		t.Fatalf("undo %+v, warning %q", u, warning)
	}
	var got []BranchGone
	for _, p := range u.Parts {
		b, err := ParseBranchGone(p)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, b)
	}
	here, there := BranchGone{Project: r.ID, Branch: "work", Tip: tip}, BranchGone{Project: r.ID, Branch: "work", Origin: true, Tip: tip}
	if !slices.Equal(got, []BranchGone{here, there}) {
		t.Fatalf("parts %+v", got)
	}
	for _, b := range got {
		if w, why := h.store.BranchStands(ctx, b); w != undo.AsLeft {
			t.Errorf("%s stands %v (%s) right after the delete", b.Part().ID, w, why)
		}
	}

	// Back where it was: nothing left to do.
	if _, err := h.store.RestoreBranch(ctx, RestoreBranchOptions{ProjectID: r.ID, Branch: "work", Commit: tip, OriginCommit: tip}); err != nil {
		t.Fatal(err)
	}
	for _, b := range got {
		if w, _ := h.store.BranchStands(ctx, b); w != undo.AsBefore {
			t.Errorf("%s stands %v once back", b.Part().ID, w)
		}
	}
	// Made again at another commit, here and on origin: left as it is.
	git(t, f.project, "branch", "-f", "work", "main")
	git(t, f.project, "push", "-q", "-f", "origin", "main:work")
	for _, b := range got {
		if w, why := h.store.BranchStands(ctx, b); w != undo.Moved || !strings.Contains(why, "made again since, at ") {
			t.Errorf("%s stands %v (%s) once made again elsewhere", b.Part().ID, w, why)
		}
	}
	if w, _ := h.store.BranchStands(ctx, BranchGone{Project: "r-gone", Branch: "work", Tip: tip}); w != undo.Gone {
		t.Errorf("a removed project's branch stands %v", w)
	}
}

// A delete that went from only one place records only that one: origin has no copy, and a
// refused delete records nothing.
func TestDeleteBranchRecordsWhatWent(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	git(t, f.project, "branch", "local-only")
	m, dctx, rec := branchUndos(t, h.store)
	if _, err := h.store.DeleteBranch(dctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "local-only", Remote: true}); err != nil {
		t.Fatal(err)
	}
	if u, _ := rec.Made(ctx); u == nil || len(u.Parts) != 1 || u.Parts[0].ID != "local-only" {
		t.Fatalf("undo %+v, want the branch here alone", u)
	}

	// Unmerged, not forced: refused before anything went, and its undo with it.
	pushedWork(t, f)
	rec = m.Recorder(undo.Plan{Command: "git.branch.delete", Principal: undo.User, Class: undo.Compensating, Label: "Deleted branch work"})
	if _, err := h.store.DeleteBranch(undo.WithRecorder(ctx, rec), DeleteBranchOptions{ProjectID: r.ID, Branch: "work"}); err == nil {
		t.Fatal("an unmerged branch went without force")
	}
	if u, _ := rec.Made(ctx); u != nil {
		t.Errorf("a refused delete left the undo %+v", u)
	}
	if list, _ := m.List(ctx, undo.User); len(list) != 1 {
		t.Errorf("undos %+v, want the first delete's alone", list)
	}
}

// A crash during the delete leaves its undo pending: the next start makes it live with the
// places the branch went from, and drops it where the branch still stands as before.
func TestDeleteBranchUndoAfterACrash(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	tip := pushedWork(t, f)
	here, there := BranchGone{Project: r.ID, Branch: "work", Tip: tip}, BranchGone{Project: r.ID, Branch: "work", Origin: true, Tip: tip}

	// It went here and the daemon died before origin's went.
	m, dctx, _ := branchUndos(t, h.store)
	if err := undo.RecordPending(dctx, here.Part(), there.Part()); err != nil {
		t.Fatal(err)
	}
	git(t, f.project, "branch", "-D", "work")
	m.Settle(ctx)
	list, err := m.List(ctx, undo.User)
	if err != nil || len(list) != 1 || len(list[0].Parts) != 1 || list[0].Parts[0].ID != "work" {
		t.Fatalf("after the start %+v, %v: want the branch here alone, live", list, err)
	}

	// It died before anything went: nothing to take back.
	git(t, f.project, "branch", "work", tip)
	m, dctx, _ = branchUndos(t, h.store)
	if err := undo.RecordPending(dctx, here.Part(), there.Part()); err != nil {
		t.Fatal(err)
	}
	m.Settle(ctx)
	if list, _ := m.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("after the start %+v, want none", list)
	}
}
