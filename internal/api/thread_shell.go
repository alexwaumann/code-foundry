package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// StopShell stops one of a thread's own background shells
// (internal/store/thread/servers.go).
func (h *Thread) StopShell(ctx context.Context, threadID, taskID string) (*v1.Thread, error) {
	s, err := h.store.StopShell(ctx, threadID, taskID)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// backgroundShellsToProto is Thread.background_shells.
func backgroundShellsToProto(shells []thread.BackgroundShell) []*v1.BackgroundShell {
	if len(shells) == 0 {
		return nil
	}
	out := make([]*v1.BackgroundShell, 0, len(shells))
	for _, sh := range shells {
		p := &v1.BackgroundShell{TaskId: sh.TaskID, Description: sh.Description, Command: sh.Command}
		p.StartedAt = timestamp(sh.StartedAt)
		for _, port := range sh.Ports {
			p.Ports = append(p.Ports, uint32(port))
		}
		out = append(out, p)
	}
	return out
}
