package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// RequestPageBackend can reach only the executable that owns this document.
// The plugin can publish a newer model during the call. Deliver its answer
// to the same page, never to a replacement document or executable.
func (m *Manager) RequestPageBackend(ctx context.Context, binding string, req pluginsdk.SurfaceRequest) (json.RawMessage, error) {
	if err := hostkit.CheckPageRequest(req.Instance, req.Version, req.Name, req.Input); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	in := m.surf.lookup(req.Instance)
	if in == nil || binding == "" {
		return nil, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || e.state != StateRunning || e.actor == nil {
		m.mu.Unlock()
		return nil, staleVersionError{}
	}
	a := e.actor
	conn := a.running()
	m.mu.Unlock()
	if conn == nil {
		return nil, staleVersionError{}
	}

	ctx, cancel := context.WithTimeout(ctx, m.opts.ActTimeout)
	defer cancel()
	if err := in.lockOpen(ctx, conn); err != nil {
		return nil, err
	}
	current := in.openConn == conn && in.page.session == a.pageSession && in.page.id() == binding &&
		len(in.watchers) > 0 && in.state.Phase == PhaseLive && in.view != nil && in.version == req.Version
	allowed := current && slices.ContainsFunc(in.view.Requests, func(r pluginsdk.PageRequest) bool { return r.Name == req.Name })
	in.mu.Unlock()
	if !current {
		return nil, staleVersionError{}
	}
	if !allowed {
		return nil, fmt.Errorf("%w: request %q is unavailable on this page", ErrFailedPrecondition, req.Name)
	}
	if !a.pageCalls.allow(m.opts.Now(), 32) {
		return nil, refuse.Passing("%w: too many plugin page requests", ErrFailedPrecondition)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var reply json.RawMessage
	if err := conn.Call(ctx, hostkit.MethodSurfaceRequest, req, &reply); err != nil {
		var refused *pluginsdk.Error
		switch {
		case errors.As(err, &refused):
			return nil, fmt.Errorf("%w: %s", ErrPluginRefused, refused.Message)
		case errors.Is(err, pluginsdk.ErrClosed):
			return nil, fmt.Errorf("%w: the plugin stopped during the request", ErrUnavailable)
		default:
			return nil, err
		}
	}
	if len(reply) > pluginsdk.MaxPageReply || !json.Valid(reply) {
		return nil, fmt.Errorf("%w: expected a JSON reply up to 256 KiB", ErrPluginRefused)
	}
	return reply, nil
}
