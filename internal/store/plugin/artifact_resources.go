package plugin

import (
	"context"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactResourceGroup is the group checked by PageService before calling
// this provider. Keep the resource subset tied to the SDK catalog. A new
// command or navigation in pr.read must never become an artifact read.
const ArtifactResourceGroup = "pr.read"

var artifactResources = func() []string {
	for _, group := range pluginsdk.Capabilities() {
		if group.Name == ArtifactResourceGroup {
			return group.PageOnly
		}
	}
	return nil
}()

func artifactQuery(name, args string, watch bool) (ResourceQuery, error) {
	spec, ok := pluginsdk.PageCommand(name)
	if !ok || !spec.Resource || !spec.ReadOnly || (watch && spec.OneShot) || !slices.Contains(artifactResources, name) {
		return ResourceQuery{}, fmt.Errorf("%w: unavailable artifact resource", ErrInvalidArgument)
	}
	return resourceQuery(FrontendCall{Command: name, ArgsJSON: args, ReadOnly: true}, spec)
}

// ReadArtifactResource uses the same argument checks, size limits and
// provider as a plugin read. The caller owns the revocable context.
func (m *Manager) ReadArtifactResource(ctx context.Context, name, args string) ResourceSnapshot {
	q, err := artifactQuery(name, args, false)
	if err != nil {
		return ResourceSnapshot{Err: err}
	}
	return m.readResource(ctx, q)
}

// WatchArtifactResource shares the consumer limit across copies of one
// edition, and the producer with all authorized viewers of this query.
func (m *Manager) WatchArtifactResource(ctx context.Context, documentID, name, args string) (<-chan ResourceSnapshot, error) {
	q, err := artifactQuery(name, args, true)
	if err != nil {
		return nil, err
	}
	if documentID == "" || m.opts.Resources == nil {
		return nil, fmt.Errorf("%w: missing artifact document or provider", ErrFailedPrecondition)
	}
	return m.watchResource(ctx, q, resourceOwner{artifactDocument: documentID}, nil, nil)
}
