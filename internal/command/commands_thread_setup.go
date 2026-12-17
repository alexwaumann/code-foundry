package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// The ways out of a thread's setup (docs/notes/instant-threads-2-actions.md). The GUI
// offers them in the composer: Cancel while a setup runs; Try again and Edit after it
// failed or was cancelled, with thread.remove beside them. No chord and no palette
// entry: they fit one moment of one thread, and When cannot see its state.

// keptClause says which worktrees a cleanup left, "" when none.
func keptClause(kept []string) string {
	if len(kept) == 0 {
		return ""
	}
	return "; kept for the work in them: " + strings.Join(kept, ", ")
}

func threadSetupRetry(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:         "thread.setup.retry",
		JSON:         threadRecord,
		Title:        "Try Setup Again",
		Description:  "Run a failed or canceled setup again, in the background: from the step that failed, or from the start after a cancel.",
		Category:     "Thread",
		NoPalette:    true,
		NoKeybinding: true,
		Args:         []ArgSpec{positional(idArg)},
		When:         hasThread,
		CallDetail: func(context.Context, Context, Args) (string, error) {
			return "It runs the actions set to run when a thread's worktree is made.", nil
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			res, err := b.RetrySetup(ctx, connect.NewRequest(&v1.RetryThreadSetupRequest{Id: a.String("id"), ByThreadId: askingThread(c)}))
			if err != nil {
				return Result{}, err
			}
			s := res.Msg.GetThread()
			return Result{Message: "trying the setup of thread " + threadLabel(s) + " again; thread wait follows it", JSON: publicrecord.Thread(s)}, nil
		},
	}
}

func threadSetupCancel(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:         "thread.setup.cancel",
		JSON:         reflect.TypeFor[SetupCanceled](),
		Title:        "Cancel Setup",
		Description:  "Stop a thread's running setup and remove what it made. Once Claude is starting it is too late: use thread.interrupt.",
		Category:     "Thread",
		NoPalette:    true,
		NoKeybinding: true,
		Args:         []ArgSpec{positional(idArg)},
		When:         hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.CancelSetup(ctx, connect.NewRequest(&v1.CancelThreadSetupRequest{Id: a.String("id")}))
			if err != nil {
				return Result{}, err
			}
			msg := "canceled the setup of thread " + threadLabel(res.Msg.GetThread()) + keptClause(res.Msg.GetKeptWorktrees())
			return Result{Message: msg, JSON: SetupCanceled{Thread: publicrecord.Thread(res.Msg.GetThread()), KeptWorktrees: orEmpty(res.Msg.GetKeptWorktrees())}}, nil
		},
	}
}

func threadSetupDiscard(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:         "thread.setup.discard",
		JSON:         reflect.TypeFor[SetupDiscarded](),
		Title:        "Discard Thread",
		Description:  "Forget a thread whose setup failed or was canceled, and what it made, as if it had never been sent. Gives back its draft and messages.",
		Category:     "Thread",
		NoPalette:    true,
		NoKeybinding: true,
		Args:         []ArgSpec{positional(idArg)},
		When:         hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.DiscardSetup(ctx, connect.NewRequest(&v1.DiscardThreadSetupRequest{Id: a.String("id")}))
			if err != nil {
				return Result{}, err
			}
			msg := "discarded thread " + a.String("id")
			if n := len(res.Msg.GetQueued()); n > 0 {
				msg += fmt.Sprintf(", with %s behind its first", plural(n, "queued message"))
			}
			return Result{Message: msg + keptClause(res.Msg.GetKeptWorktrees()), JSON: setupDiscarded(res.Msg)}, nil
		},
	}
}

func setupDiscarded(m *v1.DiscardThreadSetupResponse) SetupDiscarded {
	msg := func(m *v1.ThreadSetupMessage) SetupMessage {
		return SetupMessage{Text: m.GetText(), ComposerText: m.GetComposerText(), Attachments: orEmpty(m.GetAttachments())}
	}
	out := SetupDiscarded{DraftJSON: m.GetDraftJson(), Error: m.GetError(), Queued: []SetupMessage{}, KeptWorktrees: orEmpty(m.GetKeptWorktrees())}
	if f := m.GetFirst(); f != nil {
		first := msg(f)
		out.First = &first
	}
	for _, q := range m.GetQueued() {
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
