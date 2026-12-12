package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// RequestPageBackend can reach only the executable that owns this document.
// The plugin can publish a newer model during the call. Deliver its answer
// to the same page, never to a replacement document or executable.
func (m *Manager) RequestPageBackend(ctx context.Context, binding string, req pluginsdk.PageRequest) (json.RawMessage, error) {
	if err := req.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	in := m.surf.lookup(req.Instance)
	if in == nil || binding == "" {
		return nil, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || e.state != StateRunning || e.actor == nil || e.manifest.UIVersion != pluginsdk.UIVersion {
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
	live := func() bool {
		return in.openConn == conn && in.page.session == a.pageSession && in.page.id() == binding &&
			len(in.watchers) > 0 && in.state.Phase == PhaseLive && !in.hostRendered &&
			in.view != nil && in.view.Page != nil && in.view.Page.Details != nil
	}
	current := live() && in.version == req.Version
	allowed := current && slices.Contains(in.view.Page.Details.Requests, req.Name)
	in.mu.Unlock()
	if !current {
		return nil, staleVersionError{}
	}
	if !allowed {
		return nil, fmt.Errorf("%w: request %q is unavailable on this page", ErrFailedPrecondition, req.Name)
	}
	if !a.pageCalls.allow(m.opts.Now(), 32) {
		return nil, fmt.Errorf("%w: too many plugin page requests", ErrFailedPrecondition)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var reply json.RawMessage
	if err := conn.Call(ctx, pluginsdk.MethodPageRequest, req, &reply); err != nil {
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
	in.mu.Lock()
	samePage := live()
	in.mu.Unlock()
	if !samePage {
		return nil, staleVersionError{}
	}
	if len(reply) > pluginsdk.MaxPageReply || !json.Valid(reply) {
		return nil, fmt.Errorf("%w: expected a JSON reply up to 256 KiB", ErrPluginRefused)
	}
	return reply, nil
}
