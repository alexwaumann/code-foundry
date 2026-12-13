package plugin

import (
	"context"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactReadGroup resolves authority in the daemon, never from a group
// supplied by a document. New registry commands require an explicit projection.
func ArtifactReadGroup(name string, watch bool) (string, error) {
	spec, ok := pluginsdk.PageCommand(name)
	if ok && spec.ReadOnly && (!watch || spec.Resource && !spec.OneShot) {
		for _, group := range artifactCapabilities {
			if spec.Resource && group.Name == "pr.read" && slices.Contains(group.PageOnly, name) {
				return group.Name, nil
			}
			if !spec.Resource && artifactCommands[name] == group.Name && slices.Contains(group.Commands, name) {
				return group.Name, nil
			}
		}
	}
	return "", fmt.Errorf("%w: unavailable artifact resource", ErrInvalidArgument)
}

var artifactCapabilities = pluginsdk.Capabilities()

// ReadArtifactResource uses the same argument checks, size limits and
// providers as plugin reads. The caller owns the revocable context.
func (m *Manager) ReadArtifactResource(ctx context.Context, name, args string) ResourceSnapshot {
	if _, err := ArtifactReadGroup(name, false); err != nil {
		return ResourceSnapshot{Err: err}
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
	if _, err := ArtifactReadGroup(name, true); err != nil {
		return nil, err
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
