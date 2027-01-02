package command

import (
	"context"
	"errors"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.unsubscribe --all --shells: the waiting strip's Stop waiting. It removes the thread's wakes and stops its background shells. It asks first only when
// there are shells, naming them,
// since a shell is the one thing it ends. Child threads are not stopped, only no longer
// listened to, so the words never say they are. Ember's thread refuses it (the store):
// its wakes run its board.

// StopThreadWaitingResult is what Thread.StopWaiting gives.
type StopThreadWaitingResult struct {
	// After the wakes went; the shells stop in the background.
	Thread *v1.Thread
	// The subscriptions it removed, and any wake held for the thread.
	Removed []*v1.ThreadSubscription
	// The shells it is stopping.
	StoppedShells []*v1.BackgroundShell
}

// StopWaitingBackend is what thread.unsubscribe --all needs of internal/api's Thread.
type StopWaitingBackend interface {
	StopWaiting(ctx context.Context, threadID string, shells bool) (*StopThreadWaitingResult, error)
}

// stopWaitingConfirm asks about shells, naming them.
func stopWaitingConfirm(shells []*v1.BackgroundShell) string {
	names := make([]string, len(shells))
	for i, sh := range shells {
		names[i] = shellName(sh)
	}
	return "This stops " + plural(len(shells), "background shell") + ": " + strings.Join(names, ", ") + ". Its other waits end too; child threads keep working."
}

// StopWaitingMessage says what a stop did and what still runs.
func StopWaitingMessage(res *StopThreadWaitingResult) string {
	var did []string
	if n := len(res.Removed); n > 0 {
		did = append(did, "removed "+plural(n, "wake"))
	}
	if n := len(res.StoppedShells); n > 0 {
		did = append(did, "stopping "+plural(n, "background shell"))
	}
	msg := "thread " + threadLabel(res.Thread) + " had nothing to stop"
	if len(did) > 0 {
		msg = "thread " + threadLabel(res.Thread) + ": " + strings.Join(did, ", ")
	}
	if n := int(res.Thread.GetBackgroundAgentsRunning()); n > 0 {
		msg += "; " + plural(n, "subagent") + " still running"
	}
	return msg
}

// shownArg binds the yes to the shells the question named (Command.BindConfirm): their
// task ids, comma-separated. The CLI's --yes leaves it empty: it asked for no list.
var shownArg = ArgSpec{Name: "shown-digest", Type: String, Internal: ForQuestion, Description: "The task ids of the shells the user was shown: " +
	"it refuses if another one runs by then. --yes alone stops what runs"}

// noShellsShown binds a yes to no shell: the shells changed between the question and its
// binding, so any that runs refuses.
const noShellsShown = "-"

// shellIDs are the shells' task ids, sorted and comma-separated.
func shellIDs(shells []*v1.BackgroundShell) string {
	ids := make([]string, len(shells))
	for i, sh := range shells {
		ids[i] = sh.GetTaskId()
	}
	slices.Sort(ids)
	return strings.Join(ids, ",")
}

// errShellsChanged refuses a yes given to another list of shells. Nothing was stopped.
var errShellsChanged = errors.New("the thread's background shells changed since you were asked; nothing was stopped, so ask again")

// canStopWaiting is when the Stop Waiting row is offered: in a window, not for a resident
// thread, which always refuses it. From the CLI whenever a thread is named, so that the refusal
// says why.
func canStopWaiting(b ThreadBackend) func(Context) bool {
	return func(c Context) bool {
		if !hasThread(c) {
			return false
		}
		if c.ActiveView == "" {
			return true
		}
		res, err := b.Get(context.Background(), c.ActiveThreadID, false)
		return err == nil && res.GetKind() != v1.ThreadKind_THREAD_KIND_RESIDENT
	}
}

// stopWaitingShells are the shells that thread.unsubscribe --all --shells stops, which it asks
// about; none for any other call. A resident thread refuses in Run (the store's rule), so it is
// not asked first.
func stopWaitingShells(b ThreadBackend) func(context.Context, Args) []*v1.BackgroundShell {
	return func(ctx context.Context, a Args) []*v1.BackgroundShell {
		if !a.Bool("all") || !a.Bool("shells") {
			return nil
		}
		res, err := b.Get(ctx, a.String("thread"), false)
		if err != nil || res.GetKind() == v1.ThreadKind_THREAD_KIND_RESIDENT {
			return nil // Run reports it
		}
		return res.GetBackgroundShells()
	}
}

// stopWaiting is thread.unsubscribe --all: everything that would wake the thread goes, and with
// shells its background shells stop too.
func stopWaiting(ctx context.Context, b ThreadBackend, a Args, stopping func(context.Context, Args) []*v1.BackgroundShell) (Result, error) {
	id := a.String("thread")
	if id == "" {
		return Result{}, InvalidArg("thread", "give the thread whose wakes to remove")
	}
	// A yes covers the shells it named. One that ended is fine; none is killed unnamed.
	if shown := a.String(shownArg.Name); shown != "" {
		ids := strings.Split(shown, ",")
		for _, sh := range stopping(ctx, a) {
			if !slices.Contains(ids, sh.GetTaskId()) {
				return Result{}, refuse.Said(pageapi.Changed, errShellsChanged)
			}
		}
	}
	res, err := b.StopWaiting(ctx, id, a.Bool("shells"))
	if err != nil {
		return Result{}, err
	}
	return Result{Message: StopWaitingMessage(res), JSON: pageapi.UnsubscribeResult{Removed: publicrecord.Subscriptions(res.Removed),
		Failed: []pageapi.SubscriptionFailure{}, StoppedShells: publicrecord.Shells(res.StoppedShells)}}, nil
}
