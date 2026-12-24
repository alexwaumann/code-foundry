package command

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// thread.stop-waiting: the waiting strip's Stop waiting. It removes the thread's wakes
// and stops its background shells. It asks first only when there are shells, naming them,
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

// StopWaitingBackend is what thread.stop-waiting needs of internal/api's Thread.
type StopWaitingBackend interface {
	StopWaiting(ctx context.Context, threadID string) (*StopThreadWaitingResult, error)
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

// canStopWaiting is thread.stop-waiting's When: in a window, not for a resident thread, which
// always refuses it. From the CLI whenever a thread is named, so that the refusal says why.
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

func threadStopWaitingCmd(b ThreadBackend, idArg ArgSpec) Command {
	// A resident thread refuses in Run (the store's rule), so it is not asked first.
	shells := func(ctx context.Context, a Args) []*v1.BackgroundShell {
		res, err := b.Get(ctx, a.String("id"), false)
		if err != nil || res.GetKind() == v1.ThreadKind_THREAD_KIND_RESIDENT {
			return nil // Run reports it
		}
		return res.GetBackgroundShells()
	}
	return Command{
		Name:    "thread.stop-waiting",
		JSON:    reflect.TypeFor[StoppedWaiting](),
		NoIndex: true,
		Title:   "Stop Waiting",
		Description: "Remove everything that would wake a thread and stop its background shells. Child threads keep working " +
			"and subagents run to their end.",
		Category:     "Thread",
		NoKeybinding: true,
		Args:         []ArgSpec{idArg, shownArg},
		When:         canStopWaiting(b),
		Confirm:      "Stop this thread's background shells?",
		ConfirmLabel: "Stop waiting",
		BindConfirm:  shownArg.Name,
		ConfirmIf:    func(ctx context.Context, _ Context, a Args) bool { return len(shells(ctx, a)) > 0 },
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
			return stopWaitingConfirm(shells(ctx, a))
		},
		ConfirmBind: func(ctx context.Context, _ Context, a Args, asked string) string {
			now := shells(ctx, a)
			if stopWaitingConfirm(now) != asked {
				return noShellsShown
			}
			return shellIDs(now)
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			// A yes covers the shells it named. One that ended is fine; none is killed unnamed.
			if shown := a.String(shownArg.Name); shown != "" {
				ids := strings.Split(shown, ",")
				for _, sh := range shells(ctx, a) {
					if !slices.Contains(ids, sh.GetTaskId()) {
						return Result{}, connect.NewError(connect.CodeFailedPrecondition, errShellsChanged)
					}
				}
			}
			res, err := b.StopWaiting(ctx, a.String("id"))
			if err != nil {
				return Result{}, err
			}
			return Result{Message: StopWaitingMessage(res), JSON: StoppedWaiting{Thread: publicrecord.Thread(res.Thread),
				Removed: publicrecord.Subscriptions(res.Removed), StoppedShells: publicrecord.Shells(res.StoppedShells)}}, nil
		},
	}
}
