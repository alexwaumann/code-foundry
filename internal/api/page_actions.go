package api

import (
	"context"
	"fmt"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactActor has the actions and the navigations of a trusted HTML file, the same as a
// plugin's page has.
type ArtifactActor interface {
	// PageAct is a page's act on CommandService.Invoke (page_act.go).
	PageAct(name, args, caller, thread string, up plugin.Upfront) (*plugin.PageAction, error)
	// WithoutGesture is the refusal of a page's plugin command that came with no click or key
	// press.
	WithoutGesture(name string) error
}

// LiveThread reports whether a thread is there and not archived: one a page may act for.
type LiveThread func(ctx context.Context, id string) bool

// WithArtifactActions has a's actions run for the pages, each in the thread that the window
// says it acts for while live says it is one.
func (h *Page) WithArtifactActions(a ArtifactActor, live LiveThread) *Page {
	h.actions.actor, h.actions.live = a, live
	return h
}

// artifactActions holds the HTML pages' acts that have begun and not ended, so that a page has
// one call of the same at a time and at most 8.
type artifactActions struct {
	actor  ArtifactActor
	live   LiveThread
	mu     sync.Mutex
	active map[string]map[string]bool
}

// begin admits a call of the document (a page in a frame is named by its path), until finish is
// called, which may be more than once. key is the same for two that would do the same.
func (a *artifactActions) begin(document, key string) (finish func(), err error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.active == nil {
		a.active = make(map[string]map[string]bool)
	}
	calls := a.active[document]
	if calls == nil {
		calls = make(map[string]bool)
		a.active[document] = calls
	}
	if calls[key] {
		return nil, pageCallError(fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "this action is already in progress")))
	}
	if len(calls) >= 8 {
		return nil, pageCallError(fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, pageapi.Errorf(pageapi.TooMany, "too many pending actions")))
	}
	calls[key] = true
	return sync.OnceFunc(func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		delete(calls, key)
		if len(calls) == 0 {
			delete(a.active, document)
		}
	}), nil
}
