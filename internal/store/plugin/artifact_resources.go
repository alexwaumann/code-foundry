package plugin

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactRead reports a read, or with watch a snapshot to follow, that a trusted HTML page
// may ask for (pageapi's operations).
func ArtifactRead(name string, watch bool) bool {
	op, _ := pageapi.Lookup(name)
	return artifactRead(op, watch)
}

func artifactRead(op pageapi.Operation, watch bool) bool {
	return op.Kind == pageapi.Read && op.Needs != pageapi.InstalledPlugin && (op.Watch || !watch)
}

var errNoArtifactResource = fmt.Errorf("%w: unavailable artifact resource", ErrInvalidArgument)

// ReadArtifactResource uses the same argument checks, size limits and
// providers as plugin reads. The caller owns the revocable context.
func (m *Manager) ReadArtifactResource(ctx context.Context, name, args string) ResourceSnapshot {
	if !artifactRead(m.operations[name], false) {
		return ResourceSnapshot{Err: errNoArtifactResource}
	}
	p, ok := m.providers[name]
	if !ok {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, name)}
	}
	r, err := m.open(p, pageCall{args: args})
	if err != nil {
		return ResourceSnapshot{Err: err}
	}
	return m.resources.read(ctx, r)
}

// PrefetchArtifactResource is ReadArtifactResource for a value that nobody needs yet: it stays
// here for the next read or watch of the same.
func (m *Manager) PrefetchArtifactResource(ctx context.Context, name, args string) error {
	op := m.operations[name]
	if !op.Prefetch() {
		return notPrefetched(name)
	}
	p, ok := m.providers[name]
	if !ok {
		return fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, name)
	}
	r, err := m.open(p, pageCall{args: args})
	if err != nil {
		return err
	}
	return m.resources.prefetch(ctx, r)
}

// WatchArtifactResource shares the consumer limit across copies of one
// edition, and the producer with all authorized viewers of this query.
func (m *Manager) WatchArtifactResource(ctx context.Context, documentID, name, args string) (<-chan ResourceSnapshot, error) {
	if !artifactRead(m.operations[name], true) {
		return nil, errNoArtifactResource
	}
	p, ok := m.providers[name]
	if !ok || documentID == "" {
		return nil, fmt.Errorf("%w: missing artifact document or provider", ErrFailedPrecondition)
	}
	r, err := m.open(p, pageCall{args: args})
	if err != nil {
		return nil, err
	}
	return m.resources.watch(ctx, r, resourceOwner{artifactDocument: documentID}, nil, nil)
}
