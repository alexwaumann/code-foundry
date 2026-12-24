package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Resident threads and reseeds: the Thread fields and the Reseed handler.

// residentToProto maps a thread's kind, resident name, epoch and reseed state.
func residentToProto(s thread.Thread, p *v1.Thread) {
	if s.Kind == thread.KindResident {
		p.Kind, p.ResidentName = v1.ThreadKind_THREAD_KIND_RESIDENT, s.ResidentName
	}
	p.Epoch = int32(max(s.Epoch, 1))
	p.ReseedPending, p.SeedPending = s.ReseedPending, s.SeedPrefix != ""
}

// Reseed gives a thread a fresh Claude session with a seed.
func (h *Thread) Reseed(ctx context.Context, p command.ReseedThreadParams) (*command.ReseedThreadResult, error) {
	by, ok := command.AskerFrom(ctx)
	if !ok {
		c := capability.CallerFromContext(ctx)
		by = command.Asker{Agent: c.Agent, Thread: c.Thread}
	}
	s, stopped, err := h.store.Reseed(ctx, p.ID, thread.ReseedOptions{
		SystemPromptAppend: p.SystemPromptAppend, AddDirs: p.AddDirs, Prefix: p.Prefix, ByAgent: by.Agent, By: by.Thread,
	})
	if err != nil {
		return nil, threadError(err)
	}
	return &command.ReseedThreadResult{Thread: threadToProto(s), Stopped: stopped}, nil
}
