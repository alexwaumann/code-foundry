package api

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// WithPlugins has Store, Fetch, Report and Backend serve a plugin's page with the plugins' handler.
func (h *Page) WithPlugins(plugins *Plugin) *Page {
	h.plugins = plugins
	return h
}

// errPluginPageOnly refuses what only a plugin's page has.
var errPluginPageOnly = connect.NewError(connect.CodeInvalidArgument, errors.New("only a plugin's page has this"))

// pluginPage is the plugin's page that ref names, as windowPage hears it, refusing an HTML page.
func (h *Page) pluginPage(ctx context.Context, ref *v1.PageRef) (*plugin.FrontendCall, error) {
	doc, mounted, err := h.windowPage(ctx, ref)
	if err != nil {
		return nil, err
	}
	if doc != nil {
		return nil, errPluginPageOnly
	}
	if err := h.needPlugins(); err != nil {
		return nil, err
	}
	return mounted, nil
}

// needPlugins refuses a plugin's page where no plugin's view is served.
func (h *Page) needPlugins() error {
	if h.plugins == nil {
		return connect.NewError(connect.CodeUnimplemented, nil)
	}
	return h.plugins.needSurfaces()
}

// Store reads or changes what a page keeps: an HTML page's storage, by its path, or a plugin
// page's preferences and what its surface's pages share.
func (h *Page) Store(ctx context.Context, req *connect.Request[v1.StorePageRequest]) (*connect.Response[v1.StorePageResponse], error) {
	doc, _, err := h.windowPage(ctx, req.Msg.GetPage())
	if err != nil {
		return nil, err
	}
	if doc == nil {
		return h.storePlugin(ctx, req.Msg)
	}
	if req.Msg.GetPreferences() != nil {
		return nil, errPluginPageOnly
	}
	path := doc.Path
	var vals map[string]string
	if set := req.Msg.GetSet(); set != nil {
		vals, err = h.store.SetStorage(ctx, path, set.GetKey(), set.Value)
	} else {
		vals, err = h.store.Storage(ctx, path)
	}
	if err != nil {
		return nil, pageError(err)
	}
	return connect.NewResponse(&v1.StorePageResponse{Values: vals}), nil
}

// storePlugin reads a plugin page's preferences and what its surface's pages share, or changes
// one of the two.
func (h *Page) storePlugin(ctx context.Context, q *v1.StorePageRequest) (*connect.Response[v1.StorePageResponse], error) {
	mounted, err := h.pluginPage(ctx, q.GetPage())
	if err != nil {
		return nil, err
	}
	if q.GetSet() != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("a plugin's page keeps preferences, not keys"))
	}
	var state, shared *string // nil: read it
	if change := q.GetPreferences(); change != nil {
		state, shared = change.StateJson, change.SharedJson
	}
	out, surfaces := &v1.StorePageResponse{}, h.plugins.surfaces
	if shared == nil {
		out.StateJson, err = surfaces.PagePreferences(mounted.Instance, mounted.Binding, state)
	}
	if err == nil && state == nil {
		out.SharedJson, err = surfaces.SharedPreferences(mounted.Instance, mounted.Binding, shared)
	}
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(out), nil
}

// Fetch makes one HTTP request for a page: a trusted HTML page, capped per page file, or a
// mounted plugin's page, capped per plugin.
func (h *Page) Fetch(ctx context.Context, req *connect.Request[v1.FetchPageRequest]) (*connect.Response[v1.FetchPageResponse], error) {
	doc, _, err := h.windowPage(ctx, req.Msg.GetPage())
	if err != nil {
		return nil, err
	}
	m := req.Msg
	var client *proxyfetch.Client
	var key string
	if doc != nil {
		if client = h.fetch; client == nil {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon does not fetch for pages"))
		}
		a, err := h.fetcher(ctx, *doc)
		if err != nil {
			return nil, pageError(err)
		}
		key = "page:" + a.Path
	} else {
		mounted, err := h.pluginPage(ctx, m.GetPage())
		if err != nil {
			return nil, err
		}
		if client = h.plugins.fetch; client == nil {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon does not fetch for pages"))
		}
		name, err := h.plugins.surfaces.PagePlugin(mounted.Instance, mounted.Binding)
		if err != nil {
			return nil, pluginError(err)
		}
		// Apart from "plugin:<name>", whose places the saved-token requests use.
		key = "plugin-page:" + name
	}
	res, err := client.Do(ctx, proxyfetch.Request{
		Key: key, URL: m.GetUrl(), Method: m.GetMethod(), Header: m.GetHeaders(), Body: m.GetBody(),
		Timeout: time.Duration(m.GetTimeoutMs()) * time.Millisecond,
	})
	if err != nil {
		return nil, fetchError(err)
	}
	return connect.NewResponse(&v1.FetchPageResponse{
		Status: uint32(res.Status), StatusText: res.StatusText, Headers: res.Header, Body: res.Body, Url: res.URL,
	}), nil
}

// Report takes what the app saw go wrong in a plugin's page that it shows.
func (h *Page) Report(ctx context.Context, req *connect.Request[v1.ReportPageRequest]) (*connect.Response[v1.ReportPageResponse], error) {
	mounted, err := h.pluginPage(ctx, req.Msg.GetPage())
	if err != nil {
		return nil, err
	}
	var errs []plugin.PageError
	for _, e := range req.Msg.Errors {
		errs = append(errs, plugin.PageError{Message: e.Message, Failed: e.Failed, Count: int(e.Count)})
	}
	if err := h.plugins.surfaces.ReportPageErrors(mounted.Instance, mounted.Binding, mounted.Version, errs); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.ReportPageResponse{}), nil
}

// Backend calls an operation of the page's own backend, by the binding that the window gave: the
// page cannot address an arbitrary plugin, instance or JSON-RPC method.
func (h *Page) Backend(ctx context.Context, req *connect.Request[v1.PageBackendRequest]) (*connect.Response[v1.PageBackendResponse], error) {
	mounted, err := h.pluginPage(ctx, req.Msg.GetPage())
	if err != nil {
		return nil, err
	}
	msg := req.Msg
	data, err := h.plugins.surfaces.RequestPageBackend(ctx, mounted.Binding, pluginsdk.SurfaceRequest{
		Instance: mounted.Instance, Version: mounted.Version, Name: msg.Name, Input: json.RawMessage(msg.InputJson),
		Context: plugin.UiContextOf(contextFromProto(msg.Context)),
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.PageBackendResponse{DataJson: string(data)}), nil
}

// Credential returns only editor metadata or a bounded service response, for a key of a trusted
// HTML page's or a plugin page's secrets.
func (h *Page) Credential(ctx context.Context, req *connect.Request[v1.PageCredentialRequest]) (*connect.Response[v1.PageCredentialResponse], error) {
	doc, _, err := h.windowPage(ctx, req.Msg.GetPage())
	if err != nil {
		return nil, err
	}
	q := req.Msg
	if doc != nil {
		status, err := h.store.ArtifactCredential(ctx, page.ArtifactCredentialRequest{
			ServiceOrigin: q.ServiceOrigin, FetchURL: q.FetchUrl, ArtifactDocument: *doc,
			Key: q.Key, Revision: q.Revision, Value: q.Value, Remove: q.Remove,
		})
		if err != nil {
			return nil, pageError(err)
		}
		return connect.NewResponse(&v1.PageCredentialResponse{
			ServiceOrigin: status.ServiceOrigin, HttpStatus: int32(status.Response.Status), StatusText: status.Response.Text, Headers: status.Response.Header, Body: status.Response.Body,
			Revision: status.Revision, Saved: status.Saved, MaxBytes: int32(status.MaxBytes), CleanupPending: status.CleanupPending,
		}), nil
	}
	mounted, err := h.pluginPage(ctx, q.GetPage())
	if err != nil {
		return nil, err
	}
	if q.Remove {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("a plugin's secrets are removed with plugin.secrets.delete"))
	}
	info, err := h.plugins.surfaces.PageCredential(ctx, plugin.PageCredentialRequest{
		ServiceOrigin: q.ServiceOrigin, FetchURL: q.FetchUrl,
		Instance: mounted.Instance, Binding: mounted.Binding, Key: q.Key, Value: q.Value, ExpectedUpdatedAtMS: q.ExpectedUpdatedAtMs,
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.PageCredentialResponse{
		ServiceOrigin: info.ServiceOrigin, HttpStatus: int32(info.Response.Status), StatusText: info.Response.Text, Headers: info.Response.Header, Body: info.Response.Body,
		Plugin: info.Plugin, BackendAccess: info.BackendAccess, UpdatedAtMs: info.UpdatedAtMS, MaxBytes: plugin.MaxSecretBytes,
	}), nil
}
