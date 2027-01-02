package command

import (
	"context"
	"reflect"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// threadArchive is thread.archive: archive a thread (Claude closed, its shells
// removed, unpinned, listed apart) or unarchive it (back in the thread list, still
// disconnected) with --archived=false. Archiving asks for confirmation only
// while Claude is working or waiting on the user's answer, since it ends that turn, or
// while the thread's background agents or shells run, since they stop with it, or
// while a hidden thread below it that the daemon archives with it is working or
// waiting (commands_thread_cascade.go); idle, finished, errored and stopped threads
// archive at once, and unarchiving never asks (nor cascades). A thread archiving itself
// mid-turn is not asked about its own turn either: nothing is cut off, it is archived
// when the turn ends (Deferred). Given several threads it acts on each
// (commands_thread_bulk.go), with descendants-of on a thread's subtree
// (commands_thread_descendants.go).
func threadArchive(b ThreadBackend, l layoutstore.Store) Command {
	return Command{
		Name:  "thread.archive",
		JSON:  reflect.TypeFor[pageapi.ThreadBatch](),
		Title: "Archive or Unarchive Thread",
		Description: "Archive a thread: Claude is closed, its terminals removed, and it is unpinned and listed apart. " +
			"Pinning or sending a message unarchives it. " +
			"A thread (or its page) may archive any thread, but unarchive only one it created (or below): another archived thread cannot be unarchived, messaged, pinned or snoozed by it: read it, or ask the user. " +
			"On itself mid-turn: at turn's end.",
		Category: "Thread",
		// cmd+shift+a was a reserved view action (the Needs you jump, now `thread.next waiting`)
		// before it was this command's; a user's override already on it keeps it.
		Keybindings:      []string{"cmd+shift+a"},
		KeybindingsYield: true,
		Args: []ArgSpec{
			orDescendants(threadsArg()),
			{Name: "archived", Type: Bool, Default: "true", Description: "Archive (true, the default) or unarchive (false)"},
			notForPages(descendantsArg("archive the threads below it (not it, unless include-root)")),
			notForPages(includeRootArg),
			notForPages(nextThreadArg),
		},
		When:         hasThreadOrCLI,
		Confirm:      "Archive thread {thread}? Claude is still working; archiving ends the turn.",
		ConfirmLabel: "Archive",
		// The window's archive is not asked about, though a stopped turn does not come back: its
		// Undo toast says that Claude was stopped, and brings back the rest. The terminal, a page
		// and a thread are asked.
		ConfirmIf: func(ctx context.Context, c Context, a Args) bool {
			return !c.ShowsToast() && notSelf(c, a, "archiving") == nil && archiveConfirm(ctx, b, c, a) != ""
		},
		Undo: archiveUndo(b, archiveUndoPlan(b)),
		DynamicConfirm: func(ctx context.Context, c Context, a Args) (string, string) {
			return archiveConfirm(ctx, b, c, a), ""
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			if err := notSelf(c, a, "archiving"); err != nil {
				return Result{}, err
			}
			if a.String("descendants-of") != "" {
				if a.Given("thread") {
					return Result{}, InvalidArg("thread", "give threads or descendants-of, not both")
				}
				return archiveSubtree(ctx, b, c, a)
			}
			if a.Bool("include-root") {
				return Result{}, InvalidArg("include-root", "include-root goes with descendants-of")
			}
			ids, err := targetThreads(c, a)
			if err != nil {
				return Result{}, err
			}
			// The thread the window shows next (commands_thread_next.go).
			next := a.String("next")
			b := withNext(b, l, c, next)
			if len(ids) > 1 {
				if next != "" {
					ids = focusedLast(l, ids)
				}
				return archiveThreads(ctx, b, c, ids, a), nil
			}
			id := ids[0]
			ctx, back, err := undoingArchive(ctx)
			if err != nil {
				return Result{}, err
			}
			res, err := b.Archive(ctx, id, a.Bool("archived"), askingThread(c))
			if err != nil {
				return Result{}, err
			}
			s := res.Thread
			if res.Deferred {
				return deferredResult("will archive thread "+threadLabel(s), s.GetId()), nil
			}
			verb := "unarchived"
			if s.GetArchivedAt() != nil {
				verb = "archived"
			}
			out := Result{Message: verb + " thread " + threadLabel(s), JSON: oneThread(s.GetId())}
			if back {
				if w := worktreeGone(ctx, b, id); w != "" {
					out.Warnings = append(out.Warnings, threadLabel(s)+": "+w)
				}
			}
			return out, nil
		},
	}
}

// orDescendants is the thread arg of thread.archive, which descendants-of may replace.
func orDescendants(s ArgSpec) ArgSpec {
	s.Required = false
	s.Description += "; or descendants-of instead"
	return s
}

// archiveConfirm is thread.archive's confirmation for this call, or "" when it needs
// none: unarchiving, or archiving a thread that is not mid-turn (archiveInterrupts).
// An unknown thread needs none either: Run reports it. Given several, archiveManyConfirm;
// given descendants-of, archiveSubtreeConfirm.
func archiveConfirm(ctx context.Context, b ThreadBackend, c Context, a Args) string {
	if a.String("descendants-of") != "" {
		if a.Given("thread") {
			return "" // Run refuses
		}
		return archiveSubtreeConfirm(ctx, b, a)
	}
	ids, err := targetThreads(c, a)
	if err != nil {
		return ""
	}
	if len(ids) > 1 {
		return archiveManyConfirm(ctx, b, c, ids, a)
	}
	if !a.Bool("archived") {
		return ""
	}
	res, err := b.Get(ctx, ids[0], false)
	if err != nil {
		return ""
	}
	return archiveOneConfirm(ctx, b, c, res)
}

// archiveOneConfirm is the confirmation for archiving s, or "" when it needs none:
// what archiving cuts off in s (archiveInterrupts) and the hidden threads below it
// still working that it archives too (hiddenWorking), in one question. A thread
// archiving itself mid-turn cuts off nothing of its own (waitsForTurn), but the threads
// below it still go with it when the turn ends.
func archiveOneConfirm(ctx context.Context, b ThreadBackend, c Context, s *v1.Thread) string {
	var parts []string
	if why, ends := archiveInterrupts(s); why != "" && !waitsForTurn(c, s) {
		parts = append(parts, why+"; archiving "+ends+".")
	}
	if kids := hiddenWorking(ctx, b, []string{s.GetId()}); len(kids) > 0 {
		parts = append(parts, hiddenWorkingText(len(kids)))
	}
	if len(parts) == 0 {
		return ""
	}
	return "Archive thread " + threadNameOrID(s) + "? " + strings.Join(parts, " ")
}

// archiveInterrupts says what archiving (or snoozing) s would cut off, and what doing
// so ends: "Claude is waiting on your answer" while a permission request or question is
// pending (status reasons "permission: ..." and "question: ...", stream_status.go), or
// "Claude is still working" while it starts or runs a turn, both "ends the turn"; the
// thread's background agents and shells running after its turn ("1 background agent
// and 2 shells are running", "stops them"), or Claude's turn to report one that just
// ended (the wake hold); "" otherwise (idle, a finished or failed turn, closing,
// stopped, and a setup in the background: no Claude yet, and a retry brings it back).
func archiveInterrupts(s *v1.Thread) (why, ends string) {
	if su := s.GetSetup(); su.GetBackground() && su.GetPhase() == v1.ThreadSetupPhase_THREAD_SETUP_PHASE_RUNNING {
		return "", ""
	}
	if why := midTurn(s); why != "" {
		return why, "ends the turn"
	}
	if s.GetState() != v1.ThreadState_THREAD_STATE_CONNECTED {
		return "", ""
	}
	agents, shells := int(s.GetBackgroundAgentsRunning()), int(s.GetBackgroundShellsRunning())
	if agents+shells == 0 {
		if s.GetBackgroundWakePending() {
			return "Claude is about to report background work that just finished", "loses that report"
		}
		return "", ""
	}
	ends = "stops them"
	if agents+shells == 1 {
		ends = "stops it"
	}
	return backgroundRunning(agents, shells), ends
}

// midTurn says why s is mid-turn: "Claude is still working" while it starts or runs a
// turn, "Claude is waiting on your answer" while a permission request or question is
// pending; "" otherwise. Stopping Claude now cuts that off (archive, snooze, a restart).
func midTurn(s *v1.Thread) string {
	if st := s.GetState(); st == v1.ThreadState_THREAD_STATE_STARTING {
		return "Claude is still working"
	} else if st != v1.ThreadState_THREAD_STATE_CONNECTED {
		return ""
	}
	switch s.GetStatus() {
	case v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION:
		if r := s.GetStatusReason(); strings.HasPrefix(r, "permission:") || strings.HasPrefix(r, "question:") {
			return "Claude is waiting on your answer"
		}
	case v1.ThreadStatus_THREAD_STATUS_BUSY:
		return "Claude is still working"
	}
	return ""
}

// backgroundRunning is "1 background agent is running", "2 background shells are
// running", "1 background agent and 2 shells are running".
func backgroundRunning(agents, shells int) string {
	what := backgroundWork(agents, shells)
	if agents+shells == 1 {
		return what + " is running"
	}
	return what + " are running"
}

// backgroundWork is "1 background agent", "2 background shells", "1 background agent
// and 2 shells"; "" for none.
func backgroundWork(agents, shells int) string {
	switch {
	case agents > 0 && shells > 0:
		return plural(agents, "background agent") + " and " + plural(shells, "shell")
	case agents > 0:
		return plural(agents, "background agent")
	case shells > 0:
		return plural(shells, "background shell")
	}
	return ""
}
