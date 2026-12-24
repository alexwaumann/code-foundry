package api

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// Restart restarts a running thread's Claude with the same conversation; Thread
// carries plugin_env_stale and plugin_env_change (internal/store/thread/envstale.go,
// restart.go).
func (h *Thread) Restart(ctx context.Context, id string) (*command.RestartThreadResult, error) {
	s, restarted, err := h.store.Restart(ctx, id)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.RestartThreadResult{Thread: threadToProto(s), Restarted: restarted}, nil
}
