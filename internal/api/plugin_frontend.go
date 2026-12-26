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
