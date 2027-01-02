package daemon

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// endRules are undo rules for an archive of s-1 and a removal of its project: every part stands
// as its change left it, and its end is the change's own (the archive's cleanup, the removal's
// Finish).
type endRules struct {
	archived func()
	removal  *projectRemoval
}

func (endRules) Stands(context.Context, undo.Undo, undo.Part) (undo.Where, string) {
	return undo.AsLeft, ""
}

func (r endRules) Finish(ctx context.Context, u undo.Undo, p undo.Part) {
	switch u.Command {
	case "thread.archive":
		r.archived()
	case "project.remove":
		r.removal.Finish(ctx, p)
	}
}

// A project's removal and the archive of a thread in its worktree each hold the worktree while
// their undos last, in either order: the end of the first keeps it for the other's undo, which
// the cleanup says, and the end of the second removes it.
func TestRemovalAndArchiveHoldTheWorktree(t *testing.T) {
	for _, tt := range []struct {
		name  string
		order []string
	}{
		{name: "archive, then remove", order: []string{"thread.archive", "project.remove"}},
		{name: "remove, then archive", order: []string{"project.remove", "thread.archive"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			start := time.Date(2027, 1, 2, 15, 0, 0, 0, time.UTC)
			now := start
			undos, record := undosAt(t, &now)

			th := thread.Thread{ID: "s-1", Name: "Fix login", ProjectID: "web", WorktreePath: undoWT, CreatedWorktree: true, Branch: "feat/x"}
			f, r := newRemovalFakes("")
			f.projects = []project.Project{{ID: "web", Name: "web", Path: "/src/web", Git: true}}
			registered := func() bool { _, ok := f.Snapshot().Project("web"); return ok }
			snap := func() *thread.Snapshot { return &thread.Snapshot{Threads: []thread.Thread{th}} }
			checkouts := func(t thread.Thread) []thread.Checkout {
				reg := registered()
				return []thread.Checkout{{ProjectID: "web", Path: t.WorktreePath, Registered: reg, Git: reg, WorktreeMode: reg && t.CreatedWorktree, Recorded: true, Primary: true}}
			}

			var removed, kept []string
			finish := func(path string, hold func(string) string) (bool, string) { // a worktree's own verdict: clean
				if slices.Contains(removed, path) {
					return false, "already gone"
				}
				if why := hold(path); why != "" {
					kept = append(kept, why)
					return false, why
				}
				removed = append(removed, path)
				return true, ""
			}
			f.finish = finish
			c := &archiveCleaner{
				log: slog.New(slog.NewTextHandler(io.Discard, nil)), projects: &cleanupProjects{},
				checkouts: checkouts, threads: snap, terminals: func() []terminal.Terminal { return nil },
				unregistered: func(_ context.Context, _, path string, hold func(string) string, _ func(context.Context, project.Worktree)) project.RemovedWorktree {
					ok, why := finish(path, hold)
					return project.RemovedWorktree{Path: path, Removed: ok, Reason: why}
				},
			}
			c.held = &undoHolds{undos: undos, sources: []holdSource{archiveHolds(snap, checkouts), removalHolds(f.RegistrationStands)}}
			c.ctx, c.cancel = context.WithCancel(context.Background())
			defer c.stop()
			r.holders = c.holders
			undos.SetRules(endRules{archived: func() { c.archived(th); c.wg.Wait() }, removal: r})

			// Each change one minute after the other, as the user would: neither cleans up at
			// once, since each has its undo.
			for i, command := range tt.order {
				now = start.Add(time.Duration(i) * time.Minute)
				switch command {
				case "thread.archive":
					th.ArchivedAt = now
					record(command, thread.Archived{Thread: th.ID, At: now.UnixMilli(), HoldsWorktree: true}.Part())
				case "project.remove":
					reg := project.Registration{ID: "web", Path: "/src/web", Name: "web", Worktrees: []string{undoWT}}
					f.projects = nil
					record(command, reg.Part())
				}
			}

			// The first undo runs out: the other keeps the worktree, and says so.
			now = start.Add(undo.For)
			undos.Sweep(t.Context())
			if len(removed) != 0 {
				t.Fatalf("removed %q while %s can be undone", removed, what(tt.order[1]))
			}
			if len(kept) != 1 || !strings.Contains(kept[0], "so "+what(tt.order[1])+" can be undone") {
				t.Errorf("kept for %q, want for %s", kept, what(tt.order[1]))
			}

			// The second runs out: nothing holds the worktree, and it goes.
			now = start.Add(time.Minute + undo.For)
			undos.Sweep(t.Context())
			if !slices.Equal(removed, []string{undoWT}) {
				t.Errorf("removed %q, want %q once both undos ran out (kept for %q)", removed, undoWT, kept)
			}
		})
	}
}

// what is what the undo of command takes back, as keptWhy says it.
func what(command string) string {
	if command == "thread.archive" {
		return archiveWhat
	}
	return removalWhat
}

// A removal's part that ends while its undo still holds (undo.run dropped it and keeps the rest)
// cleans up past its own hold; an archive that holds the same worktree still keeps it.
func TestRemovalFinishPassesItsOwnHold(t *testing.T) {
	for _, tt := range []struct {
		name    string
		archive bool
		want    []string
	}{
		{name: "its own part", want: []string{undoWT}},
		{name: "an archive's part on it", archive: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			now := time.Date(2027, 1, 2, 15, 0, 0, 0, time.UTC)
			undos, record := undosAt(t, &now)
			th := thread.Thread{ID: "s-1", ProjectID: "web", WorktreePath: undoWT, CreatedWorktree: true, Branch: "feat/x", ArchivedAt: now}
			snap := func() *thread.Snapshot { return &thread.Snapshot{Threads: []thread.Thread{th}} }
			checkouts := func(t thread.Thread) []thread.Checkout {
				return []thread.Checkout{{ProjectID: "web", Path: t.WorktreePath, Recorded: true, Primary: true}} // its project is gone
			}
			f, r := newRemovalFakes("")
			f.projects = nil
			var removed []string
			f.finish = func(path string, hold func(string) string) (bool, string) {
				if why := hold(path); why != "" {
					return false, why
				}
				removed = append(removed, path)
				return true, ""
			}
			h := &undoHolds{undos: undos, sources: []holdSource{archiveHolds(snap, checkouts), removalHolds(f.RegistrationStands)}}
			r.holders = func(skip ...holdPart) []holder { return h.holders(skip...) }
			part := project.Registration{ID: "web", Path: "/src/web", Name: "web", Worktrees: []string{undoWT}}.Part()
			record("project.remove", part)
			if tt.archive {
				record("thread.archive", thread.Archived{Thread: th.ID, At: now.UnixMilli(), HoldsWorktree: true}.Part())
			}
			r.Finish(t.Context(), part)
			if !slices.Equal(removed, tt.want) {
				t.Errorf("removed %q, want %q", removed, tt.want)
			}
		})
	}
}
