package api

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
)

// WithFetch sets the client ProxyFetch makes pages' requests with; without one it is
// Unimplemented.
func (h *Plugin) WithFetch(c *proxyfetch.Client) *Plugin {
	h.fetch = c
	return h
}

// ProxyFetch implements PluginService: ThreadService.ProxyFetch for a mounted plugin page.
func (h *Plugin) ProxyFetch(ctx context.Context, req *connect.Request[v1.PluginProxyFetchRequest]) (*connect.Response[v1.PluginProxyFetchResponse], error) {
	if h.fetch == nil {
		return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon does not fetch for pages"))
	}
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	m := req.Msg
	name, err := h.surfaces.PagePlugin(m.GetInstance(), m.GetBinding())
	if err != nil {
		return nil, pluginError(err)
	}
	// Apart from "plugin:<name>", whose places the saved-token requests use.
	res, err := h.fetch.Do(ctx, proxyfetch.Request{
		Key: "plugin-page:" + name, URL: m.GetUrl(), Method: m.GetMethod(), Header: m.GetHeaders(), Body: m.GetBody(),
		Timeout: time.Duration(m.GetTimeoutMs()) * time.Millisecond,
	})
	if err != nil {
		return nil, fetchError(err)
	}
	return connect.NewResponse(&v1.PluginProxyFetchResponse{
		Status: uint32(res.Status), StatusText: res.StatusText, Headers: res.Header, Body: res.Body, Url: res.URL,
	}), nil
}
