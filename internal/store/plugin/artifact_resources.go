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

// noArtifactResource is the refusal of name, which no page may read: also one that has another
// name now, which the refusal says.
func noArtifactResource(name string) error {
	return fmt.Errorf("%w: unavailable artifact resource%s", ErrInvalidArgument, NowCalled(name))
}

// ReadArtifactResource uses the same argument checks, size limits and
// providers as plugin reads. The caller owns the revocable context, which says
// who owns the page (WithPageOwners). fields are the paths to select, none for
// the whole value.
func (m *Manager) ReadArtifactResource(ctx context.Context, name, args string, fields ...string) ResourceSnapshot {
	if !artifactRead(m.operations[name], false) {
		return ResourceSnapshot{Err: noArtifactResource(name)}
	}
	return m.readResource(ctx, name, pageCall{args: args, fields: fields, readers: pageOwners(ctx)})
}

// PrefetchArtifactResource is ReadArtifactResource for a value that nobody needs yet: it stays
// here for the next read or watch of the same.
func (m *Manager) PrefetchArtifactResource(ctx context.Context, name, args string) error {
	return m.prefetchResource(ctx, name, pageCall{args: args, readers: pageOwners(ctx)})
}

type pageOwnersKey struct{}

// WithPageOwners says that the HTML page that reads is threads', whose sandbox its reads answer
// to (ReaderGuard). A page without it is nobody's.
func WithPageOwners(ctx context.Context, threads []string) context.Context {
	return context.WithValue(ctx, pageOwnersKey{}, threads)
}

func pageOwners(ctx context.Context) []string {
	threads, _ := ctx.Value(pageOwnersKey{}).([]string)
	return threads
}
