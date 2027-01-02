package command

import (
	"context"
	"fmt"
	"strconv"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	threadstore "github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// ArchiveUndoBackend is what the undo of an archive needs beyond thread.archive: how a
// thread's part stands now, and the end of an undo that was not used, where the thread's
// worktree cleanup, held back until then, runs.
type ArchiveUndoBackend interface {
	StandsArchived(a threadstore.Archived) (undo.Where, string)
	FinishArchived(a threadstore.Archived)
}

// archiveUndo is the undo of thread.archive, and of space.remove with its threads: a part for
// each thread that the call archived, the live hidden threads below one included, which the
// store records in the archive's own transaction (threadstore.Archived). Each goes back with
// thread.archive --archived=false, which the store does only while the thread is still
// archived with the time this archive set, and which puts back its pin, its reminder and its
// subscriptions. The worktrees stay on disk until the undo ends (Finish). A stopped turn, the
// shells and the background work do not come back, so the class is compensating. prepare
// names the change.
func archiveUndo(b ThreadBackend, prepare func(ctx context.Context, c Context, a Args) (UndoPlan, error)) *Undo {
	return &Undo{
		Class:   undo.Compensating,
		Prepare: prepare,
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) {
			a, err := threadstore.ParseArchived(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			return b.StandsArchived(a)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			a, err := threadstore.ParseArchived(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "thread.archive", Args: map[string]string{"thread": a.Thread, "archived": "false"}}, nil
		},
		Finish: func(_ context.Context, p undo.Part) {
			if a, err := threadstore.ParseArchived(p); err == nil {
				b.FinishArchived(a)
			}
		},
	}
}

// undoingArchive is ctx for thread.archive's call that puts back a part of an earlier
// archive (UndoingIn), for the store to check (threadstore.UndoingArchive); ctx for any other.
func undoingArchive(ctx context.Context) (context.Context, bool, error) {
	p, ok := UndoingIn(ctx)
	if !ok {
		return ctx, false, nil
	}
	a, err := threadstore.ParseArchived(p)
	if err != nil {
		return ctx, false, err
	}
	return threadstore.UndoingArchive(ctx, a), true, nil
}

// worktreeGone is the warning of an archive's way back for thread id whose worktree was
// deleted since the archive; "" when none was.
func worktreeGone(ctx context.Context, b ThreadBackend, id string) string {
	res, err := b.Checkouts(ctx, id, "")
	if err != nil {
		return ""
	}
	for _, co := range res.Checkouts {
		if co.GetMissing() {
			return "its worktree " + co.GetPath() + " was deleted since; its next message makes it again"
		}
	}
	return ""
}

// archiveUndoPlan is what thread.archive's call does, as its toast and undo.list say:
// "Archived “Lead”", "Archived “Lead” and its 2 worker threads", "Archived 3 threads", and
// what its undo does not bring back: a turn that archiving stops.
func archiveUndoPlan(b ThreadBackend) func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
	return func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
		if !archiveTarget(a) {
			return UndoPlan{Label: "Unarchived threads"}, nil // it records nothing to take back
		}
		var threads []*v1.Thread
		under := ""
		if root := a.String("descendants-of"); root != "" {
			targets, rootName, err := subtreeTargets(ctx, b, root, true, a.Bool("include-root"))
			if err != nil {
				return UndoPlan{}, err
			}
			threads, under = targets, rootName
		} else {
			ids, err := targetThreads(c, a)
			if err != nil {
				return UndoPlan{}, err
			}
			for _, id := range ids {
				t, err := b.Get(ctx, id, false)
				if err != nil {
					return UndoPlan{}, err
				}
				threads = append(threads, t)
			}
		}
		workers := cascadeOf(ctx, b, threads)
		plan := UndoPlan{Loses: archiveLoses(append(threads, workers...))}
		switch {
		case under != "":
			plan.Label = "Archived " + plural(len(threads), "thread") + " under “" + under + "”"
		case len(threads) == 1 && len(workers) == 0:
			plan.Label = "Archived “" + threadNameOrID(threads[0]) + "”"
		case len(threads) == 1:
			what := "its worker thread"
			if len(workers) > 1 {
				what = "its " + strconv.Itoa(len(workers)) + " worker threads"
			}
			plan.Label = "Archived “" + threadNameOrID(threads[0]) + "” and " + what
		default:
			plan.Label = "Archived " + plural(len(threads), "thread")
		}
		return plan, nil
	}
}

// cascadeOf are the live hidden threads below threads that archiving them takes along
// (threadstore.ArchiveCascade), none of threads.
func cascadeOf(ctx context.Context, b ThreadBackend, threads []*v1.Thread) []*v1.Thread {
	skip := make(map[string]bool, len(threads))
	for _, t := range threads {
		skip[t.GetId()] = true
	}
	var out []*v1.Thread
	for _, t := range threads {
		res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{ArchiveCascadeOf: t.GetId()}}))
		if err != nil {
			continue
		}
		for _, s := range res.Msg.GetThreads() {
			if !skip[s.GetId()] && s.GetArchivedAt() == nil {
				skip[s.GetId()] = true
				out = append(out, s)
			}
		}
	}
	return out
}

// archiveLoses is what archiving threads stops that an undo does not bring back: "Claude was
// stopped" for a turn (or a question) it cuts off, else the background work it stops; "" for
// nothing.
func archiveLoses(threads []*v1.Thread) string {
	background := 0
	for _, t := range threads {
		if t.GetArchivedAt() != nil {
			continue
		}
		if midTurn(t) != "" {
			return "Claude was stopped"
		}
		if why, _ := archiveInterrupts(t); why != "" {
			background++
		}
	}
	switch background {
	case 0:
		return ""
	case 1:
		return "Its background work was stopped"
	}
	return fmt.Sprintf("The background work of %d threads was stopped", background)
}
