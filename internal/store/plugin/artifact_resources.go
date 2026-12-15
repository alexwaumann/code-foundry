package plugin

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactRead reports a read, or with watch a snapshot to follow, that a trusted HTML page
// may ask for (pluginsdk's page operations).
func ArtifactRead(name string, watch bool) bool {
	spec, ok := pluginsdk.PageCommand(name)
	return ok && !spec.Plugin && spec.ReadOnly && (!watch || spec.Resource && !spec.OneShot)
}

var errNoArtifactResource = fmt.Errorf("%w: unavailable artifact resource", ErrInvalidArgument)

// ReadArtifactResource uses the same argument checks, size limits and
// providers as plugin reads. The caller owns the revocable context.
func (m *Manager) ReadArtifactResource(ctx context.Context, name, args string) ResourceSnapshot {
	if !ArtifactRead(name, false) {
		return ResourceSnapshot{Err: errNoArtifactResource}
	}
	spec, _ := pluginsdk.PageCommand(name)
	if !spec.Resource {
		return m.readArtifactCommand(ctx, name, args, spec)
	}
	q, err := resourceQuery(FrontendCall{Command: name, ArgsJSON: args, ReadOnly: true}, spec)
	if err != nil {
		return ResourceSnapshot{Err: err}
	}
	return m.readResource(ctx, q)
}

// WatchArtifactResource shares the consumer limit across copies of one
// edition, and the producer with all authorized viewers of this query.
func (m *Manager) WatchArtifactResource(ctx context.Context, documentID, name, args string) (<-chan ResourceSnapshot, error) {
	if !ArtifactRead(name, true) {
		return nil, errNoArtifactResource
	}
	spec, _ := pluginsdk.PageCommand(name)
	q, err := resourceQuery(FrontendCall{Command: name, ArgsJSON: args, ReadOnly: true}, spec)
	if err != nil {
		return nil, err
	}
	if documentID == "" || m.opts.Resources == nil {
		return nil, fmt.Errorf("%w: missing artifact document or provider", ErrFailedPrecondition)
	}
	return m.watchResource(ctx, q, resourceOwner{artifactDocument: documentID}, nil, nil)
}
