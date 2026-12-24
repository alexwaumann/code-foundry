package api

import (
	"context"
	"fmt"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Ember's chat is what the user and Ember say to each other. A command that another thread, a
// page or a plugin runs gets none of it here: thread read refuses it, and thread prompts and
// thread search leave it out. Their reads do the same (internal/pageop ember_chat_kept.go). The
// window's own calls are no command's, and threads cannot make them (capability.AllowThread).
// What Ember sends a worker is in the worker's conversation, and sending Ember a message works
// as before.

// keptFromChat is Ember's thread, and whether the command of ctx is run by neither the user nor
// Ember.
func (h *Thread) keptFromChat(ctx context.Context) (chat string, kept bool) {
	by, ok := command.AskerFrom(ctx)
	if !ok {
		c := capability.CallerFromContext(ctx)
		by = command.Asker{Agent: c.Agent, Thread: c.Thread}
	}
	if !by.Agent && !by.Outside {
		return "", false
	}
	i := slices.IndexFunc(h.store.Snapshot().Threads, func(t thread.Thread) bool {
		return t.Kind == thread.KindResident && t.ResidentName == ember.Name
	})
	if i < 0 {
		return "", false
	}
	chat = h.store.Snapshot().Threads[i].ID
	return chat, !by.Agent || by.Thread != chat
}

// keepChat refuses the command of ctx the conversation of thread id if it is Ember's.
func (h *Thread) keepChat(ctx context.Context, id string) error {
	if chat, kept := h.keptFromChat(ctx); kept && id == chat {
		return connect.NewError(connect.CodePermissionDenied, fmt.Errorf("thread %s is Ember's chat, which is for the user and Ember alone: send Ember a message instead", id))
	}
	return nil
}

// withoutChat takes Ember's chat out of a search for the command of ctx, with what it counted.
func (h *Thread) withoutChat(ctx context.Context, res *v1.SearchThreadsResponse) {
	chat, kept := h.keptFromChat(ctx)
	if !kept {
		return
	}
	names := len(res.Threads)
	res.Threads = slices.DeleteFunc(res.Threads, func(n *v1.SearchThreadName) bool { return n.GetThreadId() == chat })
	res.TotalNames -= int32(names - len(res.Threads))
	res.Groups = slices.DeleteFunc(res.Groups, func(g *v1.SearchThreadGroup) bool {
		if g.GetThreadId() != chat {
			return false
		}
		res.TotalThreads--
		res.TotalHits -= g.GetTotalHits()
		return true
	})
}
