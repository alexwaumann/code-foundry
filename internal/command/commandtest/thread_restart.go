package commandtest

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// RestartThread is a call of Thread.Restart.
type RestartThread struct {
	ID string
}

// Restart returns Current; restarted when it is CONNECTED or STARTING (then without
// plugin_env_stale), like the daemon.
func (s *Thread) Restart(_ context.Context, id string) (*command.RestartThreadResult, error) {
	if err := s.do(RestartThread{id}); err != nil {
		return nil, err
	}
	cur := s.current(id)
	st := cur.GetState()
	restarted := st == v1.ThreadState_THREAD_STATE_CONNECTED || st == v1.ThreadState_THREAD_STATE_STARTING
	if restarted {
		cur.PluginEnvStale, cur.PluginEnvChange = false, ""
	}
	return &command.RestartThreadResult{Thread: cur, Restarted: restarted}, nil
}
