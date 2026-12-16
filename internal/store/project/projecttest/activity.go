package projecttest

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// TouchNow records "TouchNow <path>".
func (f *Fake) TouchNow(path string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, "TouchNow "+path)
}

// AfterOperation records "AfterOperation <path>", with " nested" or " remote refs" for an
// operation that says so, and answers with OnAfterOperation.
func (f *Fake) AfterOperation(ctx context.Context, o project.Operated) error {
	call := "AfterOperation " + o.Worktree
	if o.Nested {
		call += " nested"
	}
	if o.RemoteRefs {
		call += " remote refs"
	}
	f.mu.Lock()
	f.Calls = append(f.Calls, call)
	f.mu.Unlock()
	if f.OnAfterOperation == nil {
		return nil
	}
	return f.OnAfterOperation(ctx, o)
}
