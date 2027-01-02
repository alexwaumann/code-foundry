package daemon

import (
	"context"
	"io"
	"log/slog"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

const undoWT = "/wt/web/feat-x"

// undoCleanupFixture is an archived thread s-1 with a worktree of its own in web, and the
// archive cleaner over it: others are the other threads, dirty marks the worktree dirty, gone
// leaves it out of the project, undos (nil: none) are the undos whose holds it reads.
type undoCleanupFixture struct {
	others      []thread.Thread
	dirty, gone bool
	undos       *undo.Manager
}

func (f undoCleanupFixture) cleaner() (*archiveCleaner, *cleanupProjects, thread.Thread) {
	status := project.Status{RefreshedAt: time.Now()}
	if f.dirty {
		status.Modified = 1
	}
	wts := []project.Worktree{{ProjectID: "web", Path: "/src/web", IsMain: true, Branch: "main", Status: project.Status{RefreshedAt: time.Now()}}}
	if !f.gone {
		wts = append(wts, project.Worktree{ProjectID: "web", Path: undoWT, Branch: "feat/x", Managed: true, Status: status})
	}
	pf := &cleanupProjects{}
	pf.Put(project.Project{ID: "web", Name: "web", Git: true, Path: "/src/web", Worktrees: wts})
	archived := thread.Thread{ID: "s-1", Name: "Fix login", ProjectID: "web", WorktreePath: undoWT, CreatedWorktree: true, Branch: "feat/x", ArchivedAt: archivedAt}
	snap := &thread.Snapshot{Threads: append([]thread.Thread{archived}, f.others...)}
	threads := func() *thread.Snapshot { return snap }
	c := &archiveCleaner{
		log: slog.New(slog.NewTextHandler(io.Discard, nil)), projects: pf, checkouts: worktreeCheckouts,
		threads: threads, terminals: func() []terminal.Terminal { return nil },
		held: &undoHolds{undos: f.undos, sources: []holdSource{archiveHolds(threads, worktreeCheckouts)}},
	}
	c.ctx, c.cancel = context.WithCancel(context.Background())
	return c, pf, archived
}

// archivedAt is when the fixtures' threads were archived.
var archivedAt = time.Date(2027, 1, 2, 15, 16, 0, 0, time.UTC)

// worktreeCheckouts is a thread's one checkout: its worktree, in worktree mode when the thread made it.
func worktreeCheckouts(t thread.Thread) []thread.Checkout {
	return []thread.Checkout{{ProjectID: "web", Path: t.WorktreePath, WorktreeMode: t.CreatedWorktree, Registered: true, Git: true, Primary: true}}
}

// undosAt is an undo store at *now, and record makes an undo of command from parts in it.
func undosAt(t *testing.T, now *time.Time) (*undo.Manager, func(command string, parts ...undo.Part) *undo.Undo) {
	t.Helper()
	d := dbtest.Open(t)
	m := undo.New(undo.Options{DB: d, Now: func() time.Time { return *now }})
	return m, func(command string, parts ...undo.Part) *undo.Undo {
		t.Helper()
		r := m.Recorder(undo.Plan{Command: command, Principal: undo.User, Class: undo.Compensating, Label: command})
		ctx := undo.WithRecorder(t.Context(), r)
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := undo.Record(ctx, tx, parts...); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		u, _ := r.Made(ctx)
		return u
	}
}

// archivePart is the part of an archive of id at archivedAt that holds its worktree.
func archivePart(id string) undo.Part {
	return thread.Archived{Thread: id, At: archivedAt.UnixMilli(), HoldsWorktree: true}.Part()
}

// The end of an archive's undo runs its cleanup (thread.Manager.FinishArchived calls the
// cleaner's archived): the worktree goes, once. It is safe to run twice, and it leaves a
// worktree that is gone already, that a thread started in meanwhile, or that has uncommitted
// work now, as the cleanup after an archive always has.
func TestArchiveUndoFinishCleanup(t *testing.T) {
	tests := []struct {
		name  string
		f     undoCleanupFixture
		runs  int
		want  []string
		calls int
	}{
		{name: "the undo ran out", runs: 1, want: []string{undoWT}, calls: 1},
		{name: "run twice", runs: 2, want: []string{undoWT}, calls: 1},
		{name: "the worktree is gone already", f: undoCleanupFixture{gone: true}, runs: 1},
		{name: "a new thread started in it", f: undoCleanupFixture{others: []thread.Thread{{ID: "s-2", Name: "New", ProjectID: "web", WorktreePath: undoWT}}}, runs: 1},
		{name: "uncommitted work now", f: undoCleanupFixture{dirty: true}, runs: 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, pf, archived := tt.f.cleaner()
			for range tt.runs {
				c.archived(archived)
				c.wg.Wait()
			}
			c.stop()
			if got := pf.removed(); !slices.Equal(got, tt.want) {
				t.Errorf("removed %q, want %q", got, tt.want)
			}
			if len(pf.removes) != tt.calls {
				t.Errorf("%d removals asked, want %d", len(pf.removes), tt.calls)
			}
		})
	}
}

// While an archive's undo lasts, its worktree is kept from every cleanup, which says until
// when: the sweep's, and another archived thread's that shares it.
func TestUndoKeepsTheWorktree(t *testing.T) {
	now := time.Now()
	undos, record := undosAt(t, &now)
	u := record("thread.archive", archivePart("s-1"))
	other := thread.Thread{ID: "s-2", Name: "Other", ProjectID: "web", WorktreePath: undoWT, ArchivedAt: archivedAt}
	c, pf, _ := undoCleanupFixture{others: []thread.Thread{other}, undos: undos}.cleaner()
	want := keptWhy(u.ExpiresAt, time.Now(), "the archive")
	if got := c.held.why(undoWT); got != want {
		t.Errorf("why %q, want %q", got, want)
	}
	if got := c.held.why("/src/web"); got != "" {
		t.Errorf("why of the main checkout %q, want none", got)
	}
	c.archived(other)
	c.wg.Wait()
	c.stop()
	if got := pf.removed(); len(got) != 0 {
		t.Errorf("removed %q while the undo keeps it", got)
	}
}

// The archive's holds read the undos that may still be taken back: an archive's part that
// stands as it left it holds the thread's worktree until the undo runs out; one whose thread
// was unarchived since, another change's part and an undo that ended hold nothing.
func TestArchiveHolds(t *testing.T) {
	now := time.Date(2027, 1, 2, 15, 17, 0, 0, time.UTC)
	undos, record := undosAt(t, &now)
	u := record("thread.archive", archivePart("s-1"), archivePart("s-2"))
	record("thread.rename", undo.Part{ID: "name", Data: []byte(`{"thread":"s-3"}`)})
	snap := &thread.Snapshot{Threads: []thread.Thread{
		{ID: "s-1", WorktreePath: "/wt/1", CreatedWorktree: true, ArchivedAt: archivedAt},
		{ID: "s-2", WorktreePath: "/wt/2", CreatedWorktree: true}, // unarchived since
		{ID: "s-3", WorktreePath: "/wt/3", CreatedWorktree: true, ArchivedAt: archivedAt},
	}}
	h := &undoHolds{undos: undos, sources: []holdSource{archiveHolds(func() *thread.Snapshot { return snap }, worktreeCheckouts)}}
	want := map[string][]worktreeHold{u.ID: {{Path: "/wt/1", Until: u.ExpiresAt, Why: "kept until 3:27 PM, so the archive can be undone", Part: ownArchive("s-1")}}}
	if got := h.byUndo(now); !reflect.DeepEqual(got, want) {
		t.Errorf("held %+v, want %+v", got, want)
	}
	now = now.Add(undo.For)
	undos.Sweep(t.Context())
	if got := h.byUndo(now); len(got) != 0 {
		t.Errorf("held %+v after the undo ran out", got)
	}
}

// An archive's part that ends while its undo still holds (undo.run dropped it and keeps the
// rest for a retry) runs its cleanup past its own hold; another thread's archive that holds the
// same worktree still keeps it.
func TestFinishPassesItsOwnHold(t *testing.T) {
	tests := []struct {
		name  string
		parts []string // the threads whose archive's part the live undo has
		want  []string
	}{
		{name: "its own part", parts: []string{"s-1", "s-9"}, want: []string{undoWT}},
		{name: "another thread's part on it", parts: []string{"s-1", "s-2"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			now := time.Now()
			undos, record := undosAt(t, &now)
			var parts []undo.Part
			for _, id := range tt.parts {
				parts = append(parts, archivePart(id))
			}
			record("thread.archive", parts...)
			other := thread.Thread{ID: "s-2", Name: "Other", ProjectID: "web", WorktreePath: undoWT, CreatedWorktree: true, ArchivedAt: archivedAt}
			c, pf, archived := undoCleanupFixture{others: []thread.Thread{other}, undos: undos}.cleaner()
			c.archived(archived) // FinishArchived's cleanup of s-1
			c.wg.Wait()
			c.stop()
			if got := pf.removed(); !slices.Equal(got, tt.want) {
				t.Errorf("removed %q, want %q", got, tt.want)
			}
		})
	}
}
