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
// providers as plugin reads. The caller owns the revocable context. fields
// are the paths to select, none for the whole value.
func (m *Manager) ReadArtifactResource(ctx context.Context, name, args string, fields ...string) ResourceSnapshot {
	if !artifactRead(m.operations[name], false) {
		return ResourceSnapshot{Err: errNoArtifactResource}
	}
	return m.readResource(ctx, name, pageCall{args: args, fields: fields})
}

// PrefetchArtifactResource is ReadArtifactResource for a value that nobody needs yet: it stays
// here for the next read or watch of the same.
func (m *Manager) PrefetchArtifactResource(ctx context.Context, name, args string) error {
	return m.prefetchResource(ctx, name, pageCall{args: args})
}

// WatchArtifactResource shares the producer with all authorized viewers of this query,
// whichever fields they select. The limit of watches is the viewer's own: one view of one
// page, so that two copies of a page on screen do not take them from each other.
func (m *Manager) WatchArtifactResource(ctx context.Context, viewer, name, args string, fields ...string) (<-chan ResourceSnapshot, error) {
	if !artifactRead(m.operations[name], true) {
		return nil, errNoArtifactResource
	}
	if viewer == "" {
		return nil, fmt.Errorf("%w: missing artifact view", ErrFailedPrecondition)
	}
	return m.watchResource(ctx, name, pageCall{args: args, fields: fields}, resourceOwner{artifactDocument: viewer})
}
