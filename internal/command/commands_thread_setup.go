package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The ways out of a thread's setup. The GUI offers them in the composer: Cancel while a
// setup runs (thread.interrupt); Try again (thread.restart) and Edit after it failed or was
// cancelled, with thread.remove beside them. thread.setup.discard is the window's: no chord and
// no palette entry, as it fits one moment of one thread, and When cannot see its state.

// setupRunning: s's setup runs in the background, which thread.interrupt cancels instead of
// a turn. setupEnded: it failed or was canceled, and thread.restart tries it again instead of
// restarting Claude, which has not started.
func setupRunning(s *v1.Thread) bool {
	return s.GetSetup().GetBackground() && s.GetSetup().GetPhase() == v1.ThreadSetupPhase_THREAD_SETUP_PHASE_RUNNING
}

func setupEnded(s *v1.Thread) bool {
	p := s.GetSetup().GetPhase()
	return p == v1.ThreadSetupPhase_THREAD_SETUP_PHASE_FAILED || p == v1.ThreadSetupPhase_THREAD_SETUP_PHASE_CANCELLED
}

// threadInterruptCmd is thread.interrupt: it stops what the thread does, its turn, or a setup
// running in the background, which it cancels with what that made.
// Worktrees that hold work stay, and the message names them.
func threadInterruptCmd(b ThreadBackend) Command {
	return Command{
		Name: "thread.interrupt",
		Page: &PageAction{
			Changes: []string{"thread.list", "thread.read"},
			// Claude gets 10 s to give back each message queued behind the turn, then 10 s for the interrupt.
			Takes: time.Minute,
		},
		JSON:  reflect.TypeFor[pageapi.ThreadInterrupted](),
		Title: "Interrupt Thread",
		Description: "Stop a thread's running turn; pending requests are withdrawn. During its setup, cancel the setup and remove what it made " +
			"(worktrees with work in them stay). Once Claude is starting, that is its turn.",
		Category: "Thread",
		// No keybinding: Escape (Claude Code's key) stopped turns by accident. The GUI
		// interrupts from the composer's Interrupt button only.
		Args: []ArgSpec{positional(threadArg())},
		When: hasThread,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			id := a.String("thread")
			if s, err := b.Get(ctx, id, false); err == nil && setupRunning(s) {
				res, err := b.CancelSetup(ctx, id)
				if err != nil {
					return Result{}, err
				}
				msg := "canceled the setup of thread " + threadLabel(res.Thread) + keptClause(res.KeptWorktrees)
				return Result{Message: msg, JSON: pageapi.ThreadInterrupted{Stopped: "setup", KeptWorktrees: orEmpty(res.KeptWorktrees)}}, nil
			}
			// Inside a thread the stopped thread's next message names the thread that
			// stopped it, not the user.
			if err := b.Interrupt(ctx, id, uctx.SenderThread()); err != nil {
				return Result{}, err
			}
			return Result{Message: "interrupted thread " + id, JSON: pageapi.ThreadInterrupted{Stopped: "turn", KeptWorktrees: []string{}}}, nil
		},
	}
}

// keptClause says which worktrees a cleanup left, "" when none.
func keptClause(kept []string) string {
	if len(kept) == 0 {
		return ""
	}
	return "; kept for the work in them: " + strings.Join(kept, ", ")
}

func threadSetupDiscard(b ThreadBackend) Command {
	return Command{
		Name:         "thread.setup.discard",
		Internal:     ForWindow,
		JSON:         reflect.TypeFor[SetupDiscarded](),
		Title:        "Discard Thread",
		Description:  "Forget a thread whose setup failed or was canceled, and what it made, as if it had never been sent. Gives back its draft and messages.",
		Category:     "Thread",
		NoPalette:    true,
		NoKeybinding: true,
		Args:         []ArgSpec{positional(threadArg())},
		When:         hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.DiscardSetup(ctx, a.String("thread"))
			if err != nil {
				return Result{}, err
			}
			msg := "discarded thread " + a.String("thread")
			if n := len(res.Queued); n > 0 {
				msg += fmt.Sprintf(", with %s behind its first", plural(n, "queued message"))
			}
			return Result{Message: msg + keptClause(res.KeptWorktrees), JSON: setupDiscarded(res)}, nil
		},
	}
}

func setupDiscarded(m *DiscardThreadSetupResult) SetupDiscarded {
	msg := func(m *v1.ThreadSetupMessage) SetupMessage {
		return SetupMessage{Text: m.GetText(), ComposerText: m.GetComposerText(), Attachments: orEmpty(m.GetAttachments())}
	}
	out := SetupDiscarded{DraftJSON: m.DraftJSON, Error: m.Error, Queued: []SetupMessage{}, KeptWorktrees: orEmpty(m.KeptWorktrees)}
	if f := m.First; f != nil {
		first := msg(f)
		out.First = &first
	}
	for _, q := range m.Queued {
		out.Queued = append(out.Queued, msg(q))
	}
	return out
}

// orEmpty is list, or an empty one for none: a list in --json is never null.
func orEmpty[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}
