package api

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// asker is the thread that a request is from, for a handler whose request names one (named,
// such as by_thread_id): an agent's is that of its token, whatever it names.
func asker(ctx context.Context, named string) string {
	return capability.CallerFromContext(ctx).Asker(named)
}

// askedBy is thread.AskedBy for a request that names the thread that asks.
func askedBy(ctx context.Context, named string) context.Context {
	return thread.AskedBy(ctx, asker(ctx, named))
}
