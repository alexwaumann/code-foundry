package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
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

// PrefetchResource reads ahead for a tab that the window is about to open, as the user, in the
// thread of that tab; or, with a page, for that page as it would read it (prefetchPage). Only
// the window's credential asks: what a thread reads ahead is its to ask for through its own
// reads.
func (h *Plugin) PrefetchResource(ctx context.Context, req *connect.Request[v1.PrefetchResourceRequest]) (*connect.Response[v1.PrefetchResourceResponse], error) {
	q := req.Msg
	if q.GetPage() != nil {
		if h.pages == nil {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("no page is read here"))
		}
		if !capability.CallerFromContext(ctx).Window {
			return nil, errNotWindow
		}
		if q.GetThreadId() != "" {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("a page reads ahead in its own thread"))
		}
		if err := h.pages.prefetchPage(ctx, q.GetPage(), q.GetResource(), q.GetArgsJson()); err != nil {
			return nil, err
		}
		return connect.NewResponse(&v1.PrefetchResourceResponse{}), nil
	}
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	if !capability.CallerFromContext(ctx).Window {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("only the app's window reads ahead for its tabs"))
	}
	if err := h.surfaces.PrefetchData(ctx, plugin.DataCall{Resource: q.Resource, Args: q.ArgsJson, Thread: q.ThreadId}); err != nil {
		return nil, pageCallError(err)
	}
	return connect.NewResponse(&v1.PrefetchResourceResponse{}), nil
}

// CallFrontend runs a page's action in the surface's own context; its reads are Invoke's with
// the page (readPage). The window relays its pages' calls with its own
// credential, and only those are a view's on screen (FrontendCall.Window).
func (h *Plugin) CallFrontend(ctx context.Context, req *connect.Request[v1.CallFrontendRequest]) (*connect.Response[v1.CallFrontendResponse], error) {
	if err := h.needSurfaces(); err != nil {
		return nil, err
	}
	msg := req.Msg
	res, err := h.surfaces.CallFrontend(ctx, plugin.FrontendCall{
		Instance: msg.Instance, Version: msg.Version, Binding: msg.Binding, Command: msg.Command,
		ArgsJSON: msg.ArgsJson, Interactive: msg.Interactive,
		ConfirmationID: msg.ConfirmationId, Approved: msg.Approved, Yes: msg.Yes,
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
