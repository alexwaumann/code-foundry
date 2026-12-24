package daemon

import (
	"context"
	"errors"
	"log/slog"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// openRequests opens the queue of what threads ask the user for (internal/store/request)
// between the threads, which show it, and the commands, which ask it and carry it out. output is
// where the threads' files of output go (paths.Output).
func openRequests(ctx context.Context, log *slog.Logger, st *stores, commands *command.Registry, token func(thread string) string, output string) (*request.Store, error) {
	requests, err := request.New(ctx, request.Options{
		DB: st.db, Threads: st.thread, Terminals: st.terminal, Bus: st.bus, Log: log.With("store", "request"),
		// As an action's run of the thread has them: what the command asks of the daemon is the
		// thread asking, and what gets past the sandbox there asks the user again.
		Env: func(id string) []string {
			return []string{paths.EnvThread + "=" + id, paths.EnvToken + "=" + token(id)}
		},
		Opened: func(ctx context.Context, id, terminal string) {
			if err := command.OpenThreadTerminal(ctx, st.layout, id, terminal); err != nil {
				log.Warn("no tab for a request's command", "thread", id, "terminal", terminal, "err", err)
			}
		},
		Invoke: func(ctx context.Context, id string, c request.Call) (string, error) {
			res, err := commands.Invoke(ctx, command.Context{ActiveThreadID: id}.ByAgent(id), c.Command, c.Args, command.Allowed())
			if err == nil && res.ExitCode != 0 {
				err = errors.New(res.Message)
			}
			return res.Message, err
		},
		Sandboxed: st.thread.Sandboxed,
		Output:    output,
	})
	if err != nil {
		return nil, err
	}
	st.thread.SetAppAsks(requests)
	commands.SetUserQueue(userQueue{Store: requests, threads: st.thread})
	return requests, nil
}

// userQueue is the queue with what the threads know of their sandbox.
type userQueue struct {
	*request.Store
	threads *thread.Manager
}

func (q userQueue) Sandboxed(id string) bool { return q.threads.Sandboxed(id) }
