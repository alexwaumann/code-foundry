package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// PullRequestOwner names the thread whose own link a thread's link to a pull request
// is.
func (h *Thread) PullRequestOwner(ctx context.Context, id string, repoSlugs []string, number int) (string, error) {
	owner, err := h.store.PullRequestOwner(ctx, id, repoSlugs, number)
	if err != nil {
		return "", threadError(err)
	}
	return owner, nil
}

// AddNote puts a note in a thread's conversation (no turn starts).
func (h *Thread) AddNote(ctx context.Context, threadID, text string) (*v1.ThreadItem, error) {
	it, err := h.store.AddNote(ctx, threadID, text)
	if err != nil {
		return nil, threadError(err)
	}
	return itemToProto(it), nil
}
