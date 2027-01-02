package project

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// dirHookRunner runs during once, the first time git runs in dir: inside a locate of a project to
// dir, while the locate holds what it holds for its write.
type dirHookRunner struct {
	ExecRunner
	mu     sync.Mutex
	dir    string
	during func()
}

func (r *dirHookRunner) arm(dir string, during func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.dir, r.during = dir, during
}

func (r *dirHookRunner) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	r.mu.Lock()
	during := r.during
	if during != nil && dir == r.dir {
		r.during = nil
	} else {
		during = nil
	}
	r.mu.Unlock()
	if during != nil {
		during()
	}
	return r.ExecRunner.Run(ctx, dir, args...)
}

// rowsOf is what the projects row, project_moves and project_moves_following hold for project id.
func rowsOf(t *testing.T, h *harness, id string) (path, moved, following string) {
	t.Helper()
	for _, q := range []struct {
		sql  string
		into *string
	}{
		{`SELECT path FROM projects WHERE id = ?`, &path},
		{`SELECT path FROM project_moves WHERE project_id = ?`, &moved},
		{`SELECT from_path || ' -> ' || to_path FROM project_moves_following WHERE project_id = ?`, &following},
	} {
		if err := h.db.QueryRow(q.sql, id).Scan(q.into); err != nil && !errors.Is(err, sql.ErrNoRows) {
			t.Fatal(err)
		}
	}
	return path, moved, following
}

// A removal that comes during a locate waits for it, and then finds the project at another folder
// than the one it read and recorded for its undo: it is refused as changed, and the locate stands
// whole, in memory and in the database. Removed again, the project's undo brings it back where it
// went.
func TestARemovalDuringALocateWaitsAndIsRefused(t *testing.T) {
	f := newFixture(t)
	hr := &dirHookRunner{}
	h := startHarness(t, "", Options{Runner: hr})
	r, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	moved := f.project + "-moved"
	if err := os.Rename(f.project, moved); err != nil {
		t.Fatal(err)
	}
	real, err := filepath.EvalSymlinks(moved)
	if err != nil {
		t.Fatal(err)
	}
	removed := make(chan error, 1)
	hr.arm(real, func() { // the removal read the project at its old folder
		go func() { removed <- h.store.UnregisterAt(context.WithoutCancel(t.Context()), r.ID, f.project) }()
	})
	if _, err := h.store.locate(t.Context(), r.ID, moved); err != nil {
		t.Fatalf("locate = %v; want it to win", err)
	}
	if err := <-removed; !errors.Is(err, refuse.ErrChanged) {
		t.Fatalf("the removal during the locate = %v; want it refused as changed", err)
	}

	if err := h.store.Refresh(t.Context(), r.ID); err != nil { // the snapshot, which locate leaves to it
		t.Fatal(err)
	}
	p := h.mustProject(t, r.ID)
	if p.Path != moved || movedOf(h, r.ID) != moved {
		t.Errorf("after both: at %s, moved %q; want both %s", p.Path, movedOf(h, r.ID), moved)
	}
	if path, at, following := rowsOf(t, h, r.ID); path != moved || at != moved || following != f.project+" -> "+moved {
		t.Errorf("rows: project %q, move %q, to follow %q", path, at, following)
	}

	// Removed again, where it is now, and undone: it comes back there, under its id.
	repo, _ := h.store.RepositoryOf(r.ID)
	reg := RegistrationOf(p, repo)
	if err := h.store.UnregisterAt(t.Context(), r.ID, p.Path); err != nil {
		t.Fatal(err)
	}
	back, err := h.store.Restore(t.Context(), reg)
	if err != nil || back.ID != r.ID || back.Path != moved {
		t.Fatalf("restored %+v, %v; want %s at %s", back, err, r.ID, moved)
	}
}

// A locate after a removal finds no project and is refused as gone, and stores nothing: no row
// and no move for a project that is not there. The removal's undo waits for the folder it
// recorded, and brings the project back once it is there again.
func TestALocateAfterARemovalIsRefused(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	r, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	p := h.mustProject(t, r.ID)
	repo, _ := h.store.RepositoryOf(r.ID)
	reg := RegistrationOf(p, repo)
	moved := f.project + "-moved"
	if err := os.Rename(f.project, moved); err != nil {
		t.Fatal(err)
	}
	if err := h.store.UnregisterAt(t.Context(), r.ID, p.Path); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Locate(t.Context(), r.ID, moved); !errors.Is(err, refuse.ErrGone) {
		t.Fatalf("locate after the removal = %v; want it refused as gone", err)
	}
	if path, at, following := rowsOf(t, h, r.ID); path != "" || at != "" || following != "" {
		t.Errorf("rows left: project %q, move %q, to follow %q", path, at, following)
	}
	if movedOf(h, r.ID) != "" {
		t.Errorf("moved in memory: %q", movedOf(h, r.ID))
	}

	if _, err := h.store.Restore(t.Context(), reg); !errors.Is(err, refuse.ErrPassing) {
		t.Fatalf("restore while its folder is away = %v; want it refused as something that may pass", err)
	}
	if err := os.Rename(moved, f.project); err != nil {
		t.Fatal(err)
	}
	back, err := h.store.Restore(t.Context(), reg)
	if err != nil || back.ID != r.ID || back.Path != f.project {
		t.Fatalf("restored %+v, %v; want %s at %s", back, err, r.ID, f.project)
	}
}

// movedOf is where the store's memory has project id located (g.moved), "" for nowhere.
func movedOf(h *harness, id string) string {
	h.store.mu.RLock()
	defer h.store.mu.RUnlock()
	return h.store.moved[id]
}
