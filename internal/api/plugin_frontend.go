package api

import (
	"context"
	"encoding/json"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

func frontendToProto(v *plugin.SurfaceView) *v1.FrontendPage {
	p := v.Frontend
	if p == nil {
		return nil
	}
	return &v1.FrontendPage{PackageSession: p.PackageSession, BackgroundOwner: p.BackgroundOwner, Entry: p.Entry, Reads: v.Reads, Commands: v.Commands, ContextJson: string(p.Context), Files: assetsToProto(p.Files)}
}

func pageAssetsToProto(v *plugin.SurfaceView) *v1.PageAssets {
	p := v.PageAssets
	if p == nil {
		return nil
	}
	return &v1.PageAssets{Entry: p.Entry, Reads: v.Reads, Commands: v.Commands, Files: assetsToProto(p.Files)}
}

func assetsToProto(files map[string]pack.Asset) map[string]*v1.FrontendAsset {
	out := make(map[string]*v1.FrontendAsset, len(files))
	for path, f := range files {
		out[path] = &v1.FrontendAsset{Mime: f.MIME, Data: f.Data}
	}
	return out
}

// PageCredential returns only editor metadata or a bounded service response.
func (h *Plugin) PageCredential(ctx context.Context, req *connect.Request[v1.PageCredentialRequest]) (*connect.Response[v1.PageCredentialResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	q := req.Msg
	info, err := h.surfaces.PageCredential(ctx, plugin.PageCredentialRequest{
		ServiceOrigin: q.ServiceOrigin, FetchURL: q.FetchUrl,
		Instance: q.Instance, Binding: q.Binding, Key: q.Key, Value: q.Value, ExpectedUpdatedAtMS: q.ExpectedUpdatedAtMs,
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.PageCredentialResponse{ServiceOrigin: info.ServiceOrigin, HttpStatus: int32(info.Response.Status), StatusText: info.Response.Text, Headers: info.Response.Header, Body: info.Response.Body, Plugin: info.Plugin, BackendAccess: info.BackendAccess, UpdatedAtMs: info.UpdatedAtMS, MaxBytes: plugin.MaxSecretBytes}), nil
}

// PagePreferences reads one page's presentation preferences and what its surface's pages
// share, or changes one of the two.
func (h *Plugin) PagePreferences(_ context.Context, req *connect.Request[v1.PagePreferencesRequest]) (*connect.Response[v1.PagePreferencesResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	q, out := req.Msg, &v1.PagePreferencesResponse{}
	var err error
	if q.SharedJson == nil {
		out.StateJson, err = h.surfaces.PagePreferences(q.Instance, q.PreferencesId, q.StateJson)
	}
	if err == nil && q.StateJson == nil {
		out.SharedJson, err = h.surfaces.SharedPreferences(q.Instance, q.PreferencesId, q.SharedJson)
	}
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(out), nil
}

// ReportPageErrors takes what the app saw go wrong in a page that it shows.
func (h *Plugin) ReportPageErrors(_ context.Context, req *connect.Request[v1.ReportPageErrorsRequest]) (*connect.Response[v1.ReportPageErrorsResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	var errs []plugin.PageError
	for _, e := range req.Msg.Errors {
		errs = append(errs, plugin.PageError{Message: e.Message, Failed: e.Failed, Count: int(e.Count)})
	}
	if err := h.surfaces.ReportPageErrors(req.Msg.Instance, req.Msg.PreferencesId, req.Msg.Version, errs); err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.ReportPageErrorsResponse{}), nil
}

// RequestPageBackend uses the binding supplied by the shell. The page
// cannot address an arbitrary plugin, instance or JSON-RPC method.
func (h *Plugin) RequestPageBackend(ctx context.Context, req *connect.Request[v1.RequestPageBackendRequest]) (*connect.Response[v1.RequestPageBackendResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	msg := req.Msg
	data, err := h.surfaces.RequestPageBackend(ctx, msg.Binding, pluginsdk.SurfaceRequest{
		Instance: msg.Instance, Version: msg.Version, Name: msg.Name, Input: json.RawMessage(msg.InputJson),
		Context: plugin.UiContextOf(contextFromProto(msg.Context)),
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.RequestPageBackendResponse{DataJson: string(data)}), nil
}

// PrefetchResource reads ahead for a tab that the window is about to open, as the user, in the
// thread of that tab. Only the window's credential asks: what a thread or a page reads ahead is
// theirs to ask for through their own reads.
func (h *Plugin) PrefetchResource(ctx context.Context, req *connect.Request[v1.PrefetchResourceRequest]) (*connect.Response[v1.PrefetchResourceResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	if !capability.CallerFromContext(ctx).Window {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("only the app's window reads ahead for its tabs"))
	}
	q := req.Msg
	if err := h.surfaces.PrefetchData(ctx, plugin.DataCall{Resource: q.Resource, Args: q.ArgsJson, Thread: q.ThreadId}); err != nil {
		return nil, pageCallError(err)
	}
	return connect.NewResponse(&v1.PrefetchResourceResponse{}), nil
}

// CallFrontend runs in the surface's own context. The window relays its pages' calls with its own
// credential, and only those are a view's on screen (FrontendCall.Window).
func (h *Plugin) CallFrontend(ctx context.Context, req *connect.Request[v1.CallFrontendRequest]) (*connect.Response[v1.CallFrontendResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	msg := req.Msg
	res, err := h.surfaces.CallFrontend(ctx, plugin.FrontendCall{
		Instance: msg.Instance, Version: msg.Version, Binding: msg.Binding, Command: msg.Command,
		ArgsJSON: msg.ArgsJson, Select: msg.Select, ReadOnly: msg.ReadOnly, Interactive: msg.Interactive,
		ConfirmationID: msg.ConfirmationId, Approved: msg.Approved, Yes: msg.Yes, Prefetch: msg.Prefetch,
		Window: capability.CallerFromContext(ctx).Window, Tab: windowTab(ctx, msg.TabId),
	})
	if err != nil {
		return nil, pageCallError(err)
	}
	out := pageActionResult(plugin.ActionResult{
		Data: res.JSON, Message: res.Message, ExitCode: res.ExitCode, Question: res.Confirmation,
	})
	out.Asked = res.Asked
	return connect.NewResponse(out), nil
}

// pageActionResult is what an action did, the same for a plugin's page and a trusted HTML file.
// The question is for the window.
func pageActionResult(res plugin.ActionResult) *v1.CallFrontendResponse {
	out := &v1.CallFrontendResponse{
		Message: res.Message, DataJson: string(res.Data), ExitCode: int32(res.ExitCode), Asked: res.Question != nil,
	}
	if q := res.Question; q != nil {
		out.Confirmation = &v1.FrontendConfirmation{Id: q.ID, Caller: q.Caller, Title: q.Title, Message: q.Message, Label: q.Label, Tone: q.Tone}
		if t := q.Thread; t != nil {
			out.Confirmation.Thread = &v1.ThreadWork{Repo: t.Repo, Number: t.Number, Operation: t.Operation, Task: t.Task}
		}
	}
	return out
}
