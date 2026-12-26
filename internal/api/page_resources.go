package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// ArtifactResources is the read-only portion of the shared SDK provider.
type ArtifactResources interface {
	ReadArtifactResource(ctx context.Context, name, args string, fields ...string) plugin.ResourceSnapshot
	PrefetchArtifactResource(ctx context.Context, name, args string) error
	// WatchArtifactResources is of one view, which session names.
	WatchArtifactResources(ctx context.Context, session string) (*plugin.PageWatches, error)
}

func (h *Page) WithResources(provider ArtifactResources) *Page {
	h.resources = provider
	return h
}

// beginResource is doc's use for a read of name, while the page is trusted and the same, with
// its owners for the read to answer to (withOwners).
func (h *Page) beginResource(ctx context.Context, doc page.ArtifactDocument, name string) (context.Context, func(), error) {
	if !plugin.ArtifactRead(name, false) {
		return nil, nil, connect.NewError(connect.CodeInvalidArgument, errors.New("unavailable artifact resource"+plugin.NowCalled(name)))
	}
	if h.resources == nil {
		return nil, nil, connect.NewError(connect.CodeUnimplemented, nil)
	}
	active, release, err := h.store.BeginArtifactUse(ctx, doc)
	if err != nil {
		return nil, nil, pageError(err)
	}
	if active, err = h.withOwners(active, doc); err != nil {
		release()
		return nil, nil, pageError(err)
	}
	return active, release, nil
}

// withOwners is ctx for the reads of doc, which answer to the sandbox of the threads that own it:
// a thread could have a page of its own read what it may not read itself.
func (h *Page) withOwners(ctx context.Context, doc page.ArtifactDocument) (context.Context, error) {
	access, err := h.store.Access(ctx, doc.Path)
	if err != nil {
		return nil, err
	}
	var owners []string
	for _, o := range access.Owners {
		owners = append(owners, o.Thread)
	}
	return plugin.WithPageOwners(ctx, owners), nil
}

// readPage is the page ref's one-shot read of the operation called name, as that page reads it:
// an HTML page's while it is trusted and the same, answering to its owners' sandbox, with what
// its held view gets (view); a plugin's page's in its mount, with its tab's grant and budget.
// Only the window names a page (windowPage).
func (h *Page) readPage(ctx context.Context, doc *page.ArtifactDocument, mounted *plugin.FrontendCall, view, name, args string, fields []string) (string, error) {
	if mounted != nil {
		if err := h.needPlugins(); err != nil {
			return "", err
		}
		call := *mounted
		call.Command, call.ArgsJSON, call.Select, call.ReadOnly = name, args, fields, true
		res, err := h.plugins.surfaces.CallFrontend(ctx, call)
		if err != nil {
			return "", pageCallError(err)
		}
		return string(res.JSON), nil
	}
	if plugin.PluginCommand(name) {
		return "", h.withoutGesture(ctx, *doc, name) // a plugin's command, which is no read
	}
	active, release, err := h.beginResource(ctx, *doc, name)
	if err != nil {
		return "", err
	}
	defer release()
	read := active
	if open, ok := h.store.HeldArtifact(*doc, view); ok {
		read = plugin.WithOpenPage(active, open)
	}
	result := h.resources.ReadArtifactResource(read, name, args, fields...)
	if err := h.store.CheckArtifactUse(active, *doc); err != nil {
		return "", pageError(err)
	}
	if result.Err != nil {
		return "", pageCallError(result.Err)
	}
	return string(result.Data), nil
}

// prefetchPage is readPage for a value that the page does not need yet: the daemon keeps it for
// the page's next read or watch of the same, and the page hears nothing of it. A plugin's page
// spends none of its calls on it.
func (h *Page) prefetchPage(ctx context.Context, ref *v1.PageRef, name, args string) error {
	doc, mounted, err := h.windowPage(ctx, ref)
	if err != nil {
		return err
	}
	if mounted != nil {
		if err := h.needPlugins(); err != nil {
			return err
		}
		call := *mounted
		call.Command, call.ArgsJSON, call.ReadOnly, call.Prefetch = name, args, true, true
		if _, err := h.plugins.surfaces.CallFrontend(ctx, call); err != nil {
			return pageCallError(err)
		}
		return nil
	}
	active, release, err := h.beginResource(ctx, *doc, name)
	if err != nil {
		return err
	}
	defer release()
	if err := h.resources.PrefetchArtifactResource(active, name, args); err != nil {
		return pageCallError(err)
	}
	return nil
}
