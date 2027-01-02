package command

import (
	"context"
	"strconv"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	threadstore "github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// SnoozeUndoBackend is what the undo of a snooze or a pin needs beyond thread.snooze and
// thread.pin: how a thread's part stands now.
type SnoozeUndoBackend interface {
	StandsReminded(r threadstore.Reminded) (undo.Where, string)
}

// remindedUndo is the undo of thread.snooze and thread.pin: a part for each thread whose pin or
// reminder the call changed, which the store records in the row's own transaction
// (threadstore.Reminded). Each goes back with the same verb (wayBack), which the store does only
// while the thread still has the pin and the reminder this call left, and which puts back those
// it had before: a time that passed meanwhile wakes the thread at once, as does an event that
// happened meanwhile. An archive that the call ended stays ended, which the plan says (Loses).
func remindedUndo(b ThreadBackend, prepare func(ctx context.Context, c Context, a Args) (UndoPlan, error),
	wayBack func(r threadstore.Reminded) UndoCall) *Undo {
	return &Undo{
		Class:   undo.Exact,
		Prepare: prepare,
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) {
			r, err := threadstore.ParseReminded(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			return b.StandsReminded(r)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			r, err := threadstore.ParseReminded(p)
			if err != nil {
				return UndoCall{}, err
			}
			return wayBack(r), nil
		},
	}
}

// undoingReminded is ctx for thread.snooze's or thread.pin's call that puts back a part of an
// earlier one (UndoingIn), for the store to check (threadstore.UndoingReminded); ctx for any
// other.
func undoingReminded(ctx context.Context) (context.Context, threadstore.Reminded, bool, error) {
	p, ok := UndoingIn(ctx)
	if !ok {
		return ctx, threadstore.Reminded{}, false, nil
	}
	r, err := threadstore.ParseReminded(p)
	if err != nil {
		return ctx, threadstore.Reminded{}, false, err
	}
	return threadstore.UndoingReminded(ctx, r), r, true, nil
}

// snoozeWayBack is the thread.snooze that gives r's thread back the reminder it had: its args
// say which, and the store puts back the exact one from the part.
func snoozeWayBack(r threadstore.Reminded) UndoCall {
	args := map[string]string{"thread": r.Thread}
	b := r.Before
	switch {
	case b == nil:
		args["snoozed"] = "false"
	case b.Event != nil && b.Event.Plugin != "":
		args["plugin"] = b.Event.Plugin
	case b.Event != nil:
		repo, n, _ := strings.Cut(b.Event.PullRequest, "#")
		args["repo"], args["number"], args["until"] = repo, n, publicvalue.Word(b.Event.Condition)
	case b.Until != 0:
		args["at"] = time.UnixMilli(b.Until).UTC().Format(time.RFC3339)
	default:
		args["save"] = "true"
	}
	return UndoCall{Command: "thread.snooze", Args: args}
}

// pinWayBack is the thread.pin that gives r's thread back its pin, and the reminder the pin ended.
func pinWayBack(r threadstore.Reminded) UndoCall {
	return UndoCall{Command: "thread.pin", Args: map[string]string{"thread": r.Thread, "pinned": strconv.FormatBool(r.PinnedBefore)}}
}

// snoozeUndoPlan is what thread.snooze's call does, as undo.list says: "Snoozed “Lead” until Thu
// Oct 15 9:00 AM", "Saved 3 threads for later", "Unsnoozed “Lead”", and that a thread it
// unarchived stays so.
func snoozeUndoPlan(b ThreadBackend) func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
	return func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
		ids, err := targetThreads(c, a)
		if err != nil {
			return UndoPlan{}, err
		}
		threads := make([]*v1.Thread, 0, len(ids))
		for _, id := range ids {
			t, err := b.Get(ctx, id, false)
			if err != nil {
				return UndoPlan{}, err
			}
			threads = append(threads, t)
		}
		who := "“" + threadNameOrID(threads[0]) + "”"
		if len(threads) > 1 {
			who = plural(len(threads), "thread")
		}
		if !a.Bool("snoozed") {
			return UndoPlan{Label: "Unsnoozed " + who}, nil
		}
		plan := UndoPlan{Loses: unarchivedLoses(threads)}
		now := time.Now()
		req, err := snoozeRequest(a, now)
		switch {
		case err != nil:
			return UndoPlan{}, err
		case req.Save:
			plan.Label = "Saved " + who + " for later"
		case req.Event != nil:
			plan.Label = "Snoozed " + who + " until " + eventWords(req.Event)
		default:
			plan.Label = "Snoozed " + who + " until " + formatSnoozeTime(req.Until, now, time.Local)
		}
		return plan, nil
	}
}

// eventWords is a snooze's event as the end of "Snoozed … until": "#790 is merged", "Deploy (vercel)".
func eventWords(ev *v1.SnoozeEvent) string {
	e := threadstore.SnoozeEvent{Kind: threadstore.TargetPullRequest, Target: ev.GetPullRequest(),
		Condition: publicvalue.Stored(ev.GetCondition(), threadstore.SnoozeConditions)}
	if ev.GetPlugin() != "" {
		e = threadstore.SnoozeEvent{Kind: threadstore.TargetPlugin, Target: ev.GetPlugin()}
	}
	return e.WaitingFor()
}

// pinUndoPlan is what thread.pin's call does, as undo.list says: "Pinned “Lead”", "Unpinned
// “Lead”", "Pinned and unsnoozed “Lead”" (its undo puts the snooze back), "Pinned and unarchived
// “Lead”" (which its undo leaves so).
func pinUndoPlan(b ThreadBackend) func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
	return func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
		t, err := b.Get(ctx, a.String("thread"), false)
		if err != nil {
			return UndoPlan{}, err
		}
		who := "“" + threadNameOrID(t) + "”"
		switch {
		case !a.Bool("pinned"):
			return UndoPlan{Label: "Unpinned " + who}, nil
		case t.GetArchivedAt() != nil:
			return UndoPlan{Label: "Pinned and unarchived " + who, Loses: unarchivedLoses([]*v1.Thread{t})}, nil
		case t.GetSnoozedUntil() != nil || t.GetSavedAt() != nil:
			return UndoPlan{Label: "Pinned and unsnoozed " + who}, nil
		}
		return UndoPlan{Label: "Pinned " + who}, nil
	}
}

// unarchivedLoses is what a snooze or a pin of threads does that its undo leaves: an archived
// thread is unarchived. "" for none archived.
func unarchivedLoses(threads []*v1.Thread) string {
	archived := 0
	for _, t := range threads {
		if t.GetArchivedAt() != nil {
			archived++
		}
	}
	switch {
	case archived == 0:
		return ""
	case len(threads) == 1:
		return "It stays unarchived"
	case archived == 1:
		return "The archived thread stays unarchived"
	}
	return "The " + strconv.Itoa(archived) + " archived threads stay unarchived"
}
