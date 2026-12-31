package command

import (
	"context"
	"reflect"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.restart: restart a thread's Claude process with the same conversation, so it
// picks up what changed outside it, such as a plugin's session environment
// (Thread.plugin_env_stale, which the thread info card's project row shows; the
// thread's title menu then offers Restart Claude, running this command). Any thread,
// stale or not. It asks for confirmation when the restart cuts something off: a running
// turn or a pending question (interrupted), background agents or shells (stopped), a
// report Claude is about to make. After a setup failed or was canceled it runs the setup
// again instead, which asks nothing: what the setup kept stays.

// RestartThreadResult is what Thread.Restart gives.
type RestartThreadResult struct {
	Thread *v1.Thread
	// False when Claude was not running for the thread (nothing to restart).
	Restarted bool
}

// RestartBackend is what thread.restart needs of internal/api's Thread.
type RestartBackend interface {
	Restart(ctx context.Context, id string) (*RestartThreadResult, error)
}

// threadRestartConfirm is thread.restart's confirmation for this call, "" when it cuts
// nothing off (or the thread is unknown: Run reports it).
func threadRestartConfirm(ctx context.Context, b ThreadBackend, a Args) string {
	s, err := b.Get(ctx, a.String("thread"), false)
	if err != nil || setupEnded(s) {
		return ""
	}
	q := "Restart Claude for " + threadNameOrID(s) + "? The conversation continues"
	if midTurn(s) != "" {
		return q + "; the current turn is interrupted."
	}
	why, ends := archiveInterrupts(s)
	if why == "" {
		return ""
	}
	return q + ", but " + why + "; restarting " + ends + "."
}

func threadRestartCmd(b ThreadBackend) Command {
	return Command{
		Name: "thread.restart",
		Page: &PageAction{
			Changes: []string{"thread.list", "thread.read"},
			// Claude gets 10 s to end by itself, then 15 s to start.
			Takes: time.Minute,
		},
		JSON:  reflect.TypeFor[pageapi.ThreadRestarted](),
		Title: "Restart Claude",
		Description: "Restart a thread's Claude process with the same conversation, so it picks up what changed outside it, " +
			"such as a plugin's environment. A running turn is interrupted; background agents and shells stop. " +
			"A thread whose Claude is not running is left as it is: its next message starts Claude afresh. " +
			"After a setup failed or was canceled, run the setup again, in the background: from the step that failed, or from the start after a cancel.",
		Category: "Thread",
		Args:     []ArgSpec{positional(threadArg())},
		When:     hasThread,
		// The setup's actions run again on a retry: an agent's call says so.
		CallDetail: func(ctx context.Context, _ Context, a Args) (string, error) {
			if s, err := b.Get(ctx, a.String("thread"), false); err == nil && setupEnded(s) {
				return "It runs the actions set to run when a thread's worktree is made.", nil
			}
			return "", nil
		},
		Confirm:      "Restart Claude for {thread}? The conversation continues; the current turn is interrupted.",
		ConfirmLabel: "Restart",
		// The conversation stays: the user's own restart does what its button says, unasked.
		ConfirmIf: othersAsked(func(ctx context.Context, _ Context, a Args) bool {
			return threadRestartConfirm(ctx, b, a) != ""
		}),
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			return threadRestartConfirm(ctx, b, a), ""
		},
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			id := a.String("thread")
			if s, err := b.Get(ctx, id, false); err == nil && setupEnded(s) {
				s, err := b.RetrySetup(ctx, id, askingThread(c))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: "trying the setup of thread " + threadNameOrID(s) + " again; thread wait follows it",
					JSON: pageapi.ThreadRestarted{Thread: publicrecord.Thread(s), Setup: true}}, nil
			}
			res, err := b.Restart(ctx, id)
			if err != nil {
				return Result{}, err
			}
			s := res.Thread
			msg := "restarting Claude for thread " + threadNameOrID(s) + "; the conversation continues"
			if !res.Restarted {
				msg = "Claude is not running for thread " + threadNameOrID(s) + "; its next message starts it with the current environment"
			}
			return Result{Message: msg, JSON: pageapi.ThreadRestarted{Thread: publicrecord.Thread(s), Restarted: res.Restarted}}, nil
		},
	}
}

// pluginEnvLine is the line of thread.list of one thread about a changed plugin environment; "" when the
// running process has the current one.
func pluginEnvLine(s *v1.Thread) string {
	if !s.GetPluginEnvStale() {
		return ""
	}
	l := "plugin environment: changed since Claude started"
	if c := s.GetPluginEnvChange(); c != "" {
		l += " (" + c + ")"
	}
	return l + "; thread restart " + s.GetId() + " applies it"
}
