package api

import (
	"context"
	"encoding/json"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

func frontendToProto(p *plugin.FrontendPage) *v1.FrontendPage {
	if p == nil {
		return nil
	}
	out := &v1.FrontendPage{PackageSession: p.PackageSession, BackgroundOwner: p.BackgroundOwner, Entry: p.Entry, Events: p.Events, Actions: p.Actions, Reads: p.Reads, Commands: p.Commands, ContextJson: string(p.Context), Files: assetsToProto(p.Files)}
	return out
}

func assetsToProto(files map[string]pack.Asset) map[string]*v1.FrontendAsset {
	out := make(map[string]*v1.FrontendAsset, len(files))
	for path, f := range files {
		out[path] = &v1.FrontendAsset{Mime: f.MIME, Data: f.Data}
	}
	return out
}

func (h *Plugin) GetFrontendSnapshot(ctx context.Context, req *connect.Request[v1.GetFrontendSnapshotRequest]) (*connect.Response[v1.GetFrontendSnapshotResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	q := req.Msg
	events, err := h.surfaces.FrontendSnapshot(ctx, q.Instance, q.Version, q.Binding, q.Source)
	if err != nil {
		return nil, pluginError(err)
	}
	out := &v1.GetFrontendSnapshotResponse{}
	for _, event := range events {
		out.EventsJson = append(out.EventsJson, string(event))
	}
	return connect.NewResponse(out), nil
}

func (h *Plugin) WatchFrontendEvents(ctx context.Context, req *connect.Request[v1.WatchFrontendEventsRequest], stream *connect.ServerStream[v1.FrontendEvent]) error {
	if err := h.needSurfaces(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ch, err := h.surfaces.WatchFrontendEvents(ctx, req.Msg.Instance, req.Msg.Version, req.Msg.Source)
	if err != nil {
		return pluginError(err)
	}
	if err := stream.Send(nil); err != nil {
		return err
	}
	beat := newHeartbeat(h.beat)
	defer beat.Stop()
	for {
		var msg *v1.FrontendEvent
		select {
		case <-ctx.Done():
			return nil
		case <-beat.C():
			msg = &v1.FrontendEvent{Heartbeat: &v1.StreamHeartbeat{}}
		case ev, ok := <-ch:
			if !ok {
				return nil
			}
			msg = &v1.FrontendEvent{EventJson: string(ev.Event), Snapshot: ev.Snapshot}
		}
		beat.Reset()
		if err := stream.Send(msg); err != nil {
			return err
		}
	}
}

// PageCredential returns only editor metadata or a bounded service response.
func (h *Plugin) PageCredential(ctx context.Context, req *connect.Request[v1.PageCredentialRequest]) (*connect.Response[v1.PageCredentialResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	q := req.Msg
	info, err := h.surfaces.PageCredential(ctx, plugin.PageCredentialRequest{
		ServiceOrigin: q.ServiceOrigin, FetchURL: q.FetchUrl,
		Instance: q.Instance, Binding: q.Binding, Key: q.Key, Value: q.Value, ExpectedUpdatedAtMS: q.ExpectedUpdatedAtMs, ExpectedSharingRevision: q.ExpectedSharingRevision,
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.PageCredentialResponse{ServiceOrigin: info.ServiceOrigin, HttpStatus: int32(info.Response.Status), BodyJson: info.Response.JSON, Plugin: info.Plugin, BackendAccess: info.BackendAccess, Sharing: info.Sharing, SharingRevision: info.SharingRevision, UpdatedAtMs: info.UpdatedAtMS, MaxBytes: plugin.MaxSecretBytes}), nil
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
	data, err := h.surfaces.RequestPageBackend(ctx, msg.Binding, pluginsdk.PageRequest{
		Instance: msg.Instance, Version: msg.Version, Name: msg.Name, Input: json.RawMessage(msg.InputJson),
	})
	if err != nil {
		return nil, pluginError(err)
	}
	return connect.NewResponse(&v1.RequestPageBackendResponse{DataJson: string(data)}), nil
}

// CallFrontend runs in the surface's own context.
func (h *Plugin) CallFrontend(ctx context.Context, req *connect.Request[v1.CallFrontendRequest]) (*connect.Response[v1.CallFrontendResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	msg := req.Msg
	res, err := h.surfaces.CallFrontend(ctx, plugin.FrontendCall{
		Instance: msg.Instance, Version: msg.Version, Binding: msg.Binding, Command: msg.Command,
		ArgsJSON: msg.ArgsJson, Select: msg.Select, ReadOnly: msg.ReadOnly, Interactive: msg.Interactive,
		ConfirmationID: msg.ConfirmationId, Approved: msg.Approved, Yes: msg.Yes, Prefetch: msg.Prefetch,
	})
	if err != nil && msg.ReadOnly {
		return nil, pageReadError(err)
	}
	if err != nil {
		return nil, pageCallError(err)
	}
	out := pageActionResult(plugin.ActionResult{
		Data: res.JSON, Message: res.Message, ExitCode: res.ExitCode, Question: res.Confirmation, Handover: res.Handover,
	})
	out.Asked = res.Asked
	return connect.NewResponse(out), nil
}

// pageActionResult is what an action did, the same for a plugin's page and a trusted HTML file.
// The question and the handover are for the window.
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
	switch h := res.Handover; {
	case h == nil:
	case h.OpenURL != "":
		out.Handover = &v1.Handover{Value: &v1.Handover_OpenUrl{OpenUrl: h.OpenURL}}
	default:
		out.Handover = &v1.Handover{Value: &v1.Handover_Copy{Copy: h.Copy}}
	}
	return out
}
